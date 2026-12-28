# 租户组织模型实施计划

本文是 `docs/tenant-org-and-agent-identity-design.md`（下称"设计文档"）的执行计划，
交给一个实施会话按阶段完成。设计决定以设计文档为准；本文只规定做什么、按什么顺序做、
怎么测、什么时候停下来等审查。

## 0. 执行规则

- 基线：v71 提交（`CURRENT_SCHEMA_VERSION = 71`，Agent identity hash 包含 `model_config_id`）。
  本计划新增的 migration 从 v72 开始，一个阶段最多占用一个版本号。
- 每个阶段结束时停下：汇报 diff 摘要、新增/修改的测试、门槛命令结果，等待审查通过后再进入下一阶段。
  不要跨阶段连续实现。
- 每个阶段开工前，先把该阶段的具体改动清单（文件、函数、表、测试名）发给用户确认。
- 不提交、不推送，除非用户明确要求。
- 阶段门槛（每阶段都要通过）：

  ```bash
  npm run format:changed
  npm run docs:check
  make typecheck
  make test
  make build
  git diff --check
  ```

- 遵守 `CLAUDE.md`：无 admin 全局旁路；无权或不存在统一 404；迁移要有备份、前向升级、拒绝降级；
  修改共享类型后 `make sync-types`；修改 Prompt 后跑 `scripts/check-agent-runner-prompts.sh`；
  Agent 能力改动要在 Resolver、Capability Preview、Runner 三侧同时验证；
  工具屏蔽只允许发生在组织能力授权层。
- 不变式（所有阶段都必须保持）：
  1. 迁移后、启用多成员之前，每个用户看到和能操作的资源与现在完全一致。
  2. 租户组织的任何岗位都拿不到宿主机执行、宿主机上下文、宿主机 Skills；平台层逻辑
     （`resolveEffectiveAgentProfile`、`commitHostPrivilegeRevocation`）不改语义。
  3. 兼容字段 `created_by` / `owner_user_id` 继续写入，语义为"创建人"。

## P0：数据层与个人组织迁移

目标：表和列就位，历史数据回填为个人组织，新资源双写 `org_id`。对外行为不变。

实现：

1. `src/db.ts` 新增 v72 migration：
   - 建表：`organizations`、`org_roles`、`org_members`、`org_capabilities`、
     `org_member_im_identities`（列定义见设计文档第 9 节）。
   - 加列 `org_id`：`registered_groups`、`workspaces`、`agent_profiles`、`channel_accounts`、
     `scheduled_tasks`、`agent_builder_drafts`、`user_balances` 及其他按 `user_id` 归属的计费表。
   - 加列：`agent_profiles.run_as TEXT NOT NULL DEFAULT 'service'`、
     `agent_profiles.service_grants TEXT NOT NULL DEFAULT '[]'`。
   - 必要索引：`org_members(user_id)`、各资源表 `(org_id)`。
2. 回填（同一事务）：
   - 每个用户一个个人组织，`owner_user_id = user.id`；生成内置岗位 owner/admin/operator/support；
     该用户以 owner 岗位加入。
   - 资源 `org_id` 按 `created_by` / `owner_user_id` 回填；IM 遗留行按 `canAccessGroup` 的
     sibling home 规则解析；仍无法解析的保持 NULL，计数写日志。
   - `service_grants` 回填为现有 `runtime_policy` 中 skills/mcp 的精确引用，带类型：
     `skill:<id>`、`host_skill:<id>`、`mcp:<scope>:<id>`（裸 MCP ID 规范化为 `user`）；
     `inherit` 记为 `skill:*` / `host_skill:*` / `mcp:*`，保证能力不变。
3. 新增 `src/org-store.ts`：组织、岗位、成员的读写访问器；`getPersonalOrgId(userId)`。
4. 双写：`createUser` 时建个人组织；创建工作区、Profile、渠道账号、任务、Builder Draft、
   余额行时写入创建人个人组织的 `org_id`。
5. `identity_hash` 计算暂不纳入 `run_as` / `service_grants`（P2 再纳入），避免 P0 触发配置变更通知。

测试（新增）：

- `tests/org-schema-v72-migration.test.ts`
  - 从 v71 库升级：每个用户恰好一个个人组织、一个 owner 成员、四个内置岗位。
  - 各资源表 `org_id` 与创建人个人组织一致；sibling home 遗留行被正确解析；不可解析行为 NULL。
  - `service_grants` 回填：custom/inherit/disabled 三种模式各一例。
  - 回填后所有 Profile 的 `identity_hash` 不变。
  - 重复执行初始化是幂等的（不重复建组织）。
- `tests/db-upgrade-safety.test.ts`：补 v72 的备份与拒绝降级用例。
- `tests/org-store.test.ts`：访问器 CRUD、`getPersonalOrgId`、新用户自动建组织。
- 双写：在现有的工作区/Profile/渠道账号/任务创建测试中断言 `org_id` 已写入，至少各一例。

审查点：迁移 SQL、回填事务边界、幂等性、identity hash 不变。

## P1：组织 ACL 与成员管理

目标：访问控制改为基于组织成员和岗位权限；店长可以邀请成员、分配岗位。

实现：

1. `src/org-acl.ts`：`can(user, resource, permission)`，权限点见设计文档 5.2；
   资源通过 `org_id` 定位组织；`org_id` 为 NULL 的资源一律拒绝。
2. `src/web-context.ts`：`canAccessGroup` → `workspace.use`，`canModifyGroup` → `workspace.edit`，
   `canDeleteGroup` → `workspace.delete`（`is_home` 仍不可删）。函数签名不变，调用方不改。
3. 逐个检查其余按 `created_by` / `owner_user_id` 判断归属的位置：`src/routes/` 下
   agent-profiles、agents、channel-accounts、tasks、memory、files、usage、billing、workspace-config，
   以及 `src/task-acl.ts`、`src/memory-service.ts`。改为 `can()`，保留 404 语义。
4. 新路由 `src/routes/orgs.ts`：查询当前组织、成员列表、邀请（复用现有邀请码机制）、
   修改成员岗位、移除成员、转让 owner、岗位 CRUD（内置岗位不可删）。
   成员岗位变化在 P1 只改控制面权限；运行时失效在 P3 实现，P1 先在代码里留 TODO 指向 P3。
5. IM：`OWNER_REQUIRED_IM_COMMANDS`（`src/im-command-utils.ts`）的主人判断改为
   "已绑定 IM 身份且有对应控制面权限的组织成员"；未绑定时退回现有主人判断，保证单人组织行为不变。
6. 同步 `docs/API.md`、`docs/ACL-MATRIX.md`。

测试：

- `tests/org-acl.test.ts`：岗位 × 权限点矩阵（owner/admin/operator/support × 每个权限点）；
  非成员、已移除成员、跨组织访问均拒绝；NULL `org_id` 拒绝。
- `tests/routes-orgs.test.ts`：邀请、改岗位、移除、转让 owner、删除内置岗位被拒、
  非 owner 不能转让、移除最后一个 owner 被拒。
- 现有 ACL 测试（`routes-groups-owner-acl`、`routes-agents-acl`、`routes-messages-acl`、
  `routes-workspace-config-acl`、`routes-stop-interrupt-acl`、`task-acl`、`group-broadcast-acl`）
  必须全部原样通过；每个文件新增一组"同组织 operator 能用不能改"和"其他组织 404"用例。
- IM 命令：`im-owner-gate`、`owner-gate` 原样通过；新增"已绑定的 admin 岗位成员可执行 `/bind`，
  support 岗位被拒"。

审查点：所有归属判断是否都换成了 `can()`（附 grep 清单）、404 语义、单人组织行为不变。

## P2：能力登记、岗位授权与运行身份

目标：组织登记业务能力并授权给岗位；数字员工按 `run_as` 计算生效能力，Runner 只拿到授权工具。

实现：

1. 能力登记 API（`src/routes/orgs.ts`）：`org_capabilities` 增删改，引用格式与
   `runtime_policy` 一致（`system:<id>` / `user:<id>` / Skill id），可选细化到 MCP 工具名；风险等级 read/write/money。
2. 岗位授权：`org_roles.capability_grants` 读写；Profile 的 `run_as`、`service_grants` 由有 `agent.edit` 的成员修改。
3. 生效能力：新增 `src/org-effective-capabilities.ts`，
   `resolveOrgEffectiveCapabilities(profile, org, actor?)`，在 `resolveEffectiveAgentProfile` 之后调用：
   - `service`：Profile 策略 ∩ 组织上限 ∩ `service_grants`。
   - `member`：Profile 策略 ∩ 组织上限 ∩ actor 岗位授权；没有 actor 时拒绝运行。
   - 只作用于组织登记过的能力；未登记的 Runner 内置工具和 SDK 内建工具不受影响。
4. 接入三侧：
   - `src/claude-context-resolver.ts` / Effective Skill/MCP Resolver：未授权的 Skill 不挂载，未授权的 MCP Server 不注入。
   - `src/container-runner.ts` → `ContainerInput`：传入工具级屏蔽列表；
     `container/agent-runner/src/index.ts` 合并进 `disallowedTools`。
   - `src/agent-capability-preview.ts`：未授权项显示为"因岗位未授权"，并标出来源岗位。
   - 精确选择的能力被禁用或缺失时，按现有规则让配置失败。
5. 指纹：`identity_hash` 改为对生效能力计算；`member` 型额外包含 actor 岗位的 `version`。
   这一步会改变现有 hash：在 v73 migration 中对现有 Profile 重算，并保证 `service` 型、
   `service_grants` 只含继承项（`skill:*` 等）的 Profile 重算后被识别为格式变化而非配置变化（参照 v71 的处理方式），
   不触发配置变更通知。
6. 会话：`member` 型 Profile 只能挂在个人 Runtime Session 上；群聊工作区只接受 `service` 型
   （设计文档第 6 节）。IM 中 `member` 型会话的发送者必须在 `org_member_im_identities` 中绑定。
7. 修改共享类型后 `make sync-types`。

测试：

- `tests/org-effective-capabilities.test.ts`：两种 `run_as` × 授权组合的交集结果；
  组织停用能力后两种类型都收口；`member` 无 actor 时报错；平台层宿主机收口仍然先生效。
- `tests/agent-capability-preview.test.ts`：新增"因岗位未授权"展示用例。
- Runner 侧：在现有 runner 工具策略测试中新增"屏蔽列表进入 `disallowedTools`"；
  `scripts/check-agent-runner-prompts.sh` 通过。
- 三侧一致性：同一 Profile + 岗位下，Resolver 结果、Preview 结果、`ContainerInput` 内容一致。
- 指纹：v73 迁移后现有 Profile 不产生配置变更通知；修改岗位授权后 `member` 型 hash 改变、`service` 型不变。
- 绑定约束：群聊工作区绑定 `member` 型 Profile 被拒；未绑定 IM 身份的发送者使用 `member` 型会话被拒。

审查点：工具屏蔽是否只发生在组织授权层、三侧一致、hash 迁移不产生误通知。

## P3：岗位与能力变更的运行时失效

目标：岗位或能力变化即时生效，只停受影响的 Runner。

实现：

1. 新增 `src/org-runtime-mutation.ts`，复用 `quiesceWorkspaceRunnersAroundCommit` 和
   `blockGroupsForRuntimeSafety`：
   - 成员岗位变化或被移出：目标是该成员作为 actor 的 `member` 型会话。
   - 岗位授权变化：目标是该岗位成员的 `member` 型会话中，生效能力前后不同的那些。
   - 组织能力停用或删除：复用 `src/capability-runtime-mutation.ts` 的筛选，目标是引用该能力的全部会话。
   - 目标集合用生效能力前后对比计算，不能只比较 Profile 静态字段。
2. 把 P1 留下的 TODO 接入：`src/routes/orgs.ts` 的改岗位、移除成员、岗位授权、能力变更都走这里。
3. 移除成员后，该成员对该组织资源的 Web 请求和 WebSocket 订阅立即失效。

测试：

- `tests/org-runtime-mutation.test.ts`：
  - 改岗位只停该成员的 `member` 型会话，同组织其他成员和 `service` 型会话不停。
  - 岗位授权变化只停生效能力真正变化的会话。
  - 提交前后两次清理；提交后清理失败时队列被锁住，修复后可解锁。
  - 变更与新消息交错：暂停期间到达的消息不丢、不以旧能力运行。
- 移除成员后 WebSocket 订阅被断开、后续请求 404。

审查点：失效范围是否精确且不漏、fail-closed 路径。

## P4：Web 界面

目标：店长自助管理组织。

实现：

1. 路由以 `web/src/App.tsx` 为准，新增 `/org`（成员、岗位、能力三个分区），不新增兼容重定向以外的独立页面。
2. 成员页：邀请、改岗位、移除、转让 owner。岗位页：权限点与能力授权勾选。能力页：登记 MCP/Skill/工具及风险等级。
3. Agent 管理页：`run_as` 选择、`service_grants` 编辑；Capability Preview 显示岗位未授权项。
4. 导航按当前用户的组织权限显示入口；运营和客服看不到配置入口。
5. 遵守 `CLAUDE.md` 的电商视觉风格基线。

测试：

- 组件测试：按岗位隐藏配置入口；岗位权限勾选的保存与回显。
- E2E（Playwright）：店长邀请运营 → 运营登录后能对话、不能进入 Agent 编辑 → 店长收回某工具 →
  运营下一轮对话中该工具不可用并收到配置变更通知。

审查点：前端权限只做展示控制，所有限制都由后端保证。

## 交付物清单

| 阶段 | migration | 新文件                                 | 主要修改                                                        |
| ---- | --------- | -------------------------------------- | --------------------------------------------------------------- |
| P0   | v72       | `src/org-store.ts`                     | `src/db.ts`、资源创建路径                                       |
| P1   | 无        | `src/org-acl.ts`、`src/routes/orgs.ts` | `src/web-context.ts`、`src/routes/*`、`src/im-command-utils.ts` |
| P2   | v73       | `src/org-effective-capabilities.ts`    | Resolver、`src/container-runner.ts`、Runner、Capability Preview |
| P3   | 无        | `src/org-runtime-mutation.ts`          | `src/routes/orgs.ts`                                            |
| P4   | 无        | `web/src/pages/` 下组织页面            | `web/src/App.tsx`、Agent 管理页、导航                           |
