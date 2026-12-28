# 租户组织、岗位权限与数字员工运行身份（设计方案）

状态：草案，未实现。本文描述目标设计和分期，不是当前接口或数据结构的真相源。

## 1. 背景

CommerceAgent 以 SaaS 方式部署给跨境电商租户。真实商家内部至少有两类人：

- 店长或租户管理员：配置数字员工（Prompt、模型、Skill、MCP、渠道），管理成员和计费。
- 运营或客服员工：使用数字员工，不能修改配置；不同岗位能用的业务工具不同，
  例如客服能查订单但不能退款。

主流平台的做法一致：每个店铺有唯一 owner，员工按角色授权，权限细到功能模块和
查看、编辑等动作（Shopify Store owner + staff roles，Amazon Seller Central
primary user + 逐项 User Permissions）。AI Agent 的运行身份通常分两类
（Salesforce Agentforce）：面向客户的服务型 Agent 用专用 Agent 身份运行，
内部助手型 Agent 以当前使用者的权限运行。

## 2. 现状

| 方面       | 当前实现                                                                                                             | 与目标的差距                                      |
| ---------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 归属       | 工作区、Agent Profile、渠道账号、任务按个人归属（`registered_groups.created_by`、`agent_profiles.owner_user_id` 等） | 没有组织实体，多人不能共用一个工作区或数字员工    |
| 访问控制   | `src/web-context.ts` 的 `canAccessGroup` / `canModifyGroup` / `canDeleteGroup` 只判断 `created_by === user.id`       | 没有"能用但不能改"                                |
| 角色       | `users.role` 只有平台级 `admin` / `member`，`src/permissions.ts` 是平台运维权限                                      | 没有租户内岗位                                    |
| 运行时能力 | `resolveEffectiveAgentProfile` 只按 owner 是否为活跃平台 admin 收口宿主机上下文和宿主机 Skills                       | 能力不随使用者岗位变化                            |
| 业务工具   | Runner 内置工具只有渠道、任务、记忆、Agent 构建类；电商业务工具来自租户接入的 MCP Server                             | 授权粒度只有 MCP Server 级的 `runtime_policy.mcp` |
| 计费       | `user_balances` 等按 `user_id`                                                                                       | 组织内成员共享额度无法表达                        |
| 分布式准入 | `src/distributed/tenant-slots.ts` 的 tenant 是并发计数单位                                                           | 需要与组织 ID 对齐                                |

## 3. 目标与非目标

目标：

1. 引入组织（Organization）作为租户边界，工作区、数字员工、渠道账号、任务、计费归属到组织。
2. 组织内用岗位（Role）授权，区分控制面动作（改配置、管成员）和使用动作（对话、用工具）。
3. 数字员工声明运行身份：服务型或助手型，两者的能力收口规则不同。
4. 岗位或能力上限变化时，只让受影响的 Runner 失效，并复用现有的暂停队列、提交前后停
   Runner、fail-closed 链路。

非目标：

- 不改变平台层：宿主机执行、宿主机上下文和宿主机 Skills 仍只属于平台运维（`users.role = admin`），
  租户组织内任何岗位都拿不到。
- 不做行级数据权限（例如只能看某些订单）；业务数据范围由租户的 MCP Server 自己控制。
- 不做跨组织共享资源。

## 4. 权限分层

| 层         | 主体               | 决定什么                                   | 变更后的运行时影响                         |
| ---------- | ------------------ | ------------------------------------------ | ------------------------------------------ |
| 平台层     | 平台运维账号       | 宿主机能力、系统配置、全局 MCP/Skill 上架  | 现有 `commitHostPrivilegeRevocation`，不变 |
| 组织层     | 店长、管理员、员工 | 组织内资源的查看、使用、修改；业务工具授权 | 见第 8 节                                  |
| 数字员工层 | 服务型 / 助手型    | 一次 Turn 实际能用哪些工具                 | 由前两层取交集得到                         |

组织层的权限永远不能放大平台层的限制：租户组织的工作区强制 `container` 执行模式和
`managed` 上下文。

## 5. 组织与岗位模型

### 5.1 内置岗位

| 岗位       | 说明                       | 默认权限                                   |
| ---------- | -------------------------- | ------------------------------------------ |
| `owner`    | 店长，每个组织唯一，可转让 | 全部组织权限，不能被移除，只能转让         |
| `admin`    | 租户管理员                 | 除转让组织、删除组织外的全部权限           |
| `operator` | 运营                       | 使用数字员工；按授权使用业务工具；查看用量 |
| `support`  | 客服                       | 使用数字员工；按授权使用业务工具           |

组织可以基于内置岗位复制出自定义岗位。内置岗位不可删除。

### 5.2 权限点

控制面：

- `org.manage`、`org.members.manage`、`org.billing.view`、`org.billing.manage`
- `workspace.create`、`workspace.edit`、`workspace.delete`
- `agent.edit`（Prompt、模型、Skill、MCP、运行身份）、`agent.publish`
- `channel.manage`、`task.manage`、`memory.manage`

使用面：

- `workspace.use`：查看并在工作区里对话
- `agent.use`：使用某个数字员工
- `tool:<capability-id>`：使用某项业务能力（见 5.3）

### 5.3 业务能力（Capability Grant）

业务工具来自 MCP Server，单个 Server 可能同时包含查订单和退款。授权按"能力"表达：

- 能力 = 一个 MCP Server 或 Skill，可选再细化到工具名（例如 `mcp__shop__refund_order`）。
- 店长在组织层登记能力并标注风险等级（`read` / `write` / `money`），再把能力授予岗位。
- Runner 侧用 SDK `disallowedTools`（`container/agent-runner/src/index.ts` 已支持）
  屏蔽未授权的工具名；整个 Server 未授权时不挂载。

## 6. 数字员工运行身份

`agent_profiles` 新增 `run_as`：

| `run_as`  | 典型用途                       | 一次 Turn 的生效能力                               | 员工岗位变化时       |
| --------- | ------------------------------ | -------------------------------------------------- | -------------------- |
| `service` | 店铺客服，接待买家，绑定 IM 群 | Profile 策略 ∩ 组织能力上限 ∩ 该数字员工的服务授权 | 不受影响             |
| `member`  | 运营助手，帮员工查数据、改价   | Profile 策略 ∩ 组织能力上限 ∩ 当前使用者岗位授权   | 该员工的会话立即收口 |

规则：

- `service` 型的服务授权由有 `agent.edit` 的人配置，相当于专用 Agent 身份；
  配置人离职或降权不影响它运行，只是失去继续修改的权限。
- `member` 型的会话一律是个人 Runtime Session：一个会话只有一个使用者，
  使用者由会话创建人或已绑定的 IM 私聊身份决定。这样暖 Runner 的能力和使用者一一对应，
  不会出现同一个进程在不同 Turn 之间切换权限。
- `member` 型在 IM 中使用时，发送者的原生 ID 必须已绑定到组织成员；未绑定的发送者被拒绝，
  不回退到服务身份。
- 默认值：新建 Profile 为 `service`；绑定群聊的工作区只能挂 `service` 型。

## 7. 生效能力与指纹

在 `resolveEffectiveAgentProfile` 之后增加一层：

```text
effective = platformCeiling(owner)          // 现有：宿主机能力收口
          ∩ orgCeiling(org)                 // 组织登记且未停用的能力
          ∩ (run_as == service
               ? serviceGrant(profile)
               : roleGrant(actor.role))      // 当前使用者岗位授权
```

指纹：`workspace_runtime_sessions.identity_hash` 改为对 `effective` 计算，
`member` 型额外包含使用者岗位授权的版本号。这样岗位授权变化后，下一轮会命中
`planAgentProfileSessionContinuity` 的变更分支：保留 SDK 会话，插一条配置变更通知。

同时，第 8 节的失效范围也用这份 `effective` 判断，要求所有影响运行时的输入都进入
`effective`，避免"指纹没变但进程里挂着旧能力"。当前存在于指纹之外的角色依赖输入
（`src/container-runner.ts` 的 admin 专属系统 MCP、`src/index.ts` 的计费并发豁免）
在本设计中只属于平台层，租户组织不会触发它们。

## 8. 变更时的运行时失效

| 变更                             | 失效范围                                                 | 机制                                                          |
| -------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| 员工岗位变化、被移出组织         | 该员工作为使用者的 `member` 型会话                       | 暂停对应序列化键 → 提交前停 Runner → 提交 → 提交后再停 → 恢复 |
| 岗位授权变化（改了某岗位的能力） | 该岗位所有成员的 `member` 型会话中，引用了变动能力的那些 | 同上，目标集合用 `effective` 前后对比筛选                     |
| 组织能力上限变化（停用某 MCP）   | 组织内引用该能力的全部会话（两种类型）                   | 复用 `src/capability-runtime-mutation.ts` 的筛选与 quiesce    |
| Profile 修改                     | 现有逻辑，不变                                           | 现有 Agent 配置路由                                           |
| 平台运维降权                     | 现有逻辑，不变                                           | `commitHostPrivilegeRevocation`                               |

提交后清理失败时，与现有实现一样用 `blockGroupsForRuntimeSafety` 锁住受影响的队列，
不带旧能力继续运行。移出组织时，该成员的 Web 会话 Cookie 对该组织资源立即失效（ACL 实时查询）。

## 9. 数据模型

新增表：

```sql
CREATE TABLE organizations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE org_roles (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  key TEXT NOT NULL,                 -- owner/admin/operator/support/custom-*
  name TEXT NOT NULL,
  permissions TEXT NOT NULL,         -- JSON 数组，控制面与使用面权限点
  capability_grants TEXT NOT NULL,   -- JSON 数组，能力 ID
  version INTEGER NOT NULL DEFAULT 1,
  is_builtin INTEGER NOT NULL DEFAULT 0,
  UNIQUE (org_id, key)
);

CREATE TABLE org_members (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE org_capabilities (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  kind TEXT NOT NULL,                -- mcp_server / mcp_tool / skill
  ref TEXT NOT NULL,                 -- 与 runtime_policy 中的引用格式一致
  risk TEXT NOT NULL,                -- read / write / money
  status TEXT NOT NULL DEFAULT 'active'
);

CREATE TABLE org_member_im_identities (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel_account_id TEXT NOT NULL,
  native_sender_id TEXT NOT NULL,
  PRIMARY KEY (channel_account_id, native_sender_id)
);
```

新增列：

- `registered_groups`、`workspaces`、`agent_profiles`、`channel_accounts`、`scheduled_tasks`、
  `agent_builder_drafts` 增加 `org_id`；原 `created_by` / `owner_user_id` 保留，语义改为"创建人"。
- `agent_profiles.run_as`、`agent_profiles.service_grants`。
- 计费表增加 `org_id`，余额以组织为单位；成员级额度作为可选上限。

迁移（升级 `CURRENT_SCHEMA_VERSION`，带备份和拒绝降级保护）：

1. 为每个现有用户建一个个人组织，该用户为 `owner`，岗位用内置模板生成。
2. 按现有 `created_by` / `owner_user_id` 回填所有资源的 `org_id`；无法解析归属的遗留行
   沿用现有的 sibling home 解析规则，仍解析不出时标记为待处理并拒绝访问。
3. 现有 Profile 回填 `run_as = service`、`service_grants = 当前 runtime_policy 引用的全部能力`
   （带类型的字符串：`skill:<id>`、`host_skill:<id>`、`mcp:<scope>:<id>`；继承记为 `skill:*` 等），
   保证迁移后能力完全不变。
4. 余额按用户迁到对应个人组织。

迁移完成后行为与现在等价：每个人都是自己组织的店长。

## 10. 访问控制改造

- 新增 `src/org-acl.ts`：`can(user, orgResource, permission)`，内部查 `org_members` 和岗位权限。
- `canAccessGroup` / `canModifyGroup` / `canDeleteGroup` 改为委托给 `can()`，
  分别对应 `workspace.use`、`workspace.edit`、`workspace.delete`；保持"无 admin 全局旁路"
  和"不存在或无权一律 404"。
- 调用方覆盖：`src/routes/` 下的 workspaces、groups、agents、workspace-config、config、files、
  tasks、monitor，以及 `src/memory-service.ts`、`src/task-acl.ts`、`src/web.ts`、`src/index.ts`。
- IM 命令：`OWNER_REQUIRED_IM_COMMANDS` 的"主人"改为"有对应控制面权限的组织成员"。
- `docs/ACL-MATRIX.md` 和 `docs/API.md` 同步更新。

## 11. 工具屏蔽约束（已决定）

`CLAUDE.md` 第 5 节已修改为：Agent 工具权限默认开放，Agent Profile 不提供只读或受限工具模式；
唯一允许的工具屏蔽是本设计的组织能力授权层。落地时遵守：

- 屏蔽只来自"组织能力上限 ∩ 岗位授权 / 服务授权"，不在 Profile、工作区或 Runner 侧另设开关。
- 只屏蔽组织登记过的业务能力（第 5.3 节）；Runner 内置工具（渠道、任务、记忆等）和 SDK 内建工具
  不受岗位影响。
- 未授权的能力不挂载或进入 `disallowedTools`，并在 Capability Preview 中显示为"因岗位未授权"；
  精确选择的能力缺失时按现有规则让配置失败，不静默替换。
- 按种类托管：组织在某一类（Skill、宿主机 Skill、MCP）里一项都没登记时，该类完全不受组织层影响；
  只要登记了一项，该类中未登记的项一律视为未授权。所以组织一项都没登记时，行为与引入组织层之前一致。
- 工具级登记是黑名单：`mcp:<scope>:<id>#<tool>` 未授权的工具进 `disallowedTools`；
  授权某个工具会挂载它所在的 Server，同一 Server 下未登记的其他工具仍可用。
  要让某岗位只用一个 Server 的部分工具，需要把其余敏感工具也逐个登记。
- `member` 型会话只有一个使用者，即会话创建人。Web 发送者或 IM 私聊中绑定的身份必须是创建人本人，
  群聊和话题上下文不能使用 `member` 型会话。

## 12. 分期

| 阶段 | 内容                                                     | 对外行为           | 验证                                                |
| ---- | -------------------------------------------------------- | ------------------ | --------------------------------------------------- |
| P0   | 新表、`org_id` 列、个人组织迁移、双写                    | 无变化             | 迁移测试、升级安全测试、全量回归                    |
| P1   | ACL 切到 `can()`，成员邀请与岗位管理 API                 | 可以多人共用工作区 | 路由 ACL 测试按岗位矩阵重写                         |
| P2   | 组织能力登记、岗位能力授权、`run_as`、生效能力计算与指纹 | 岗位决定可用工具   | Resolver、Capability Preview、Runner 三侧一致性测试 |
| P3   | 第 8 节的失效链路                                        | 岗位变化即时生效   | 并发测试：变更与新消息交错、提交后清理失败          |
| P4   | Web：组织切换、成员与岗位页、能力授权页                  | 店长可自助管理     | E2E                                                 |

P0 和 P1 是后续所有阶段的前提。

## 13. 待决问题

1. 一个用户能否加入多个组织（代运营公司常见）。本设计的表结构支持，但 Web 需要组织切换。
2. 计费是否保留成员级额度，还是只按组织计费。
3. `money` 级能力（退款、改价）是否需要二次确认或审批流，还是岗位授权即可直接调用。
4. 分布式层 `tenant-slots` 的 tenant 是否直接改为 `org_id`。
