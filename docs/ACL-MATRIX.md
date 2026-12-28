# CommerceAgent 权限矩阵

本文档描述当前授权边界。具体中间件和条件分支以代码为准：

- Cookie 与 Permission Middleware：`src/web-context.ts`
- 组织权限判断：`src/org-acl.ts` 的 `can(user, resource, permission)`
- 资源级工作区判断：`canAccessGroup()`、`canModifyGroup()`、`canDeleteGroup()`
  （分别委托 `workspace.use`、`workspace.edit`、`workspace.delete`）
- IM Owner 命令：`src/im-command-utils.ts`、`src/index.ts` 的 `handleCommand()`
- 渠道响应对象：`src/im-audience-policy.ts`
- 路由实现：`src/routes/` 与 `src/web.ts`

## 1. 权限层次

| 层次     | 代码入口                      | 含义                                               |
| -------- | ----------------------------- | -------------------------------------------------- |
| Public   | 无 `authMiddleware`           | 无需登录                                           |
| Login    | `authMiddleware`              | 有效登录 Session                                   |
| Org      | `can()`                       | 组织 active 成员的岗位权限                         |
| Access   | `canAccessGroup`              | 组织内持有 `workspace.use`                         |
| Modify   | `canModifyGroup`              | 组织内持有 `workspace.edit`                        |
| Delete   | `canDeleteGroup`              | 持有 `workspace.delete` 且不是 Home                |
| Host     | `hasHostExecutionPermission`  | admin 角色                                         |
| System   | `systemConfigMiddleware`      | `manage_system_config`                             |
| Users    | `usersManageMiddleware`       | `manage_users`                                     |
| Invites  | `inviteManageMiddleware`      | `manage_invites`                                   |
| Audit    | `auditViewMiddleware`         | `view_audit_log`                                   |
| Billing  | Billing Middleware            | `manage_billing`                                   |
| IM Owner | `owner_im_id` 比对 + 组织成员 | 渠道原生 sender 映射到持有对应控制面权限的组织成员 |

核心原则：

- 权限来自组织成员与岗位：资源通过自身 `org_id` 定位组织，平台 `admin` 没有租户旁路。
  个人组织 `personal:<userId>` 固定本人，团队资源由 `org_id` 共享。
- `created_by` / `owner_user_id` 继续作为创建人和运行身份写入，但不再单独决定访问权。
- 团队组织的工作区强制 `container` + `managed` 上下文，任何岗位都拿不到宿主机执行、
  宿主机上下文和宿主机 Skills。
- 查不到资源和无权访问资源统一返回 `404`，避免跨用户枚举。

## 2. Public 接口

| 路由                            | 方法 | 附加条件               |
| ------------------------------- | ---- | ---------------------- |
| `/api/auth/status`              | GET  | 无                     |
| `/api/auth/setup`               | POST | 仅用户表为空           |
| `/api/auth/login`               | POST | 登录限流               |
| `/api/auth/register/status`     | GET  | 无                     |
| `/api/auth/register`            | POST | 注册策略、邀请码、限流 |
| `/api/auth/avatars/:filename`   | GET  | 仅允许受管头像路径     |
| `/api/config/appearance/public` | GET  | 只返回公开外观         |
| `/api/health`                   | GET  | 不返回敏感运行详情     |

`/ws` 不是 Public。Upgrade 时必须同时通过 Cookie Session 与 Origin 校验。

## 3. 当前用户资源

以下资源以登录用户 ID 为作用域，不接受客户端指定其他 owner：

| 路由族                                              | 权限                                          |
| --------------------------------------------------- | --------------------------------------------- |
| `/api/auth/me`、profile、password、sessions、avatar | Login，仅本人                                 |
| `/api/agent-profiles/*`                             | Login + 组织 `agent.use` / `agent.edit`       |
| `/api/channel-accounts/*`                           | Login + 本人账号或组织 `channel.manage`       |
| `/api/orgs/*`                                       | Login + 组织岗位，见 4.7                      |
| `/api/skills/*`                                     | Login，仅本人用户 Skills                      |
| 用户级 `/api/mcp-servers/*`                         | Login，仅本人配置                             |
| Workspace Memory v2                                 | Login + Workspace owner ACL，见 4.5           |
| `/api/support/*`                                    | Login + `canAccessGroup`，见 4.8              |
| CommerceAgent Owner Profile                         | Home actual owner + runtime exact-turn gate   |
| `/api/usage/*`                                      | Login；普通用户只见本人，管理视图再按角色过滤 |
| `/api/billing/my/*`                                 | Login，仅本人                                 |

`effective-capabilities` 的 `runtime_session_id` 只允许查询本人 Profile 工作区内的 Session；
不能利用 Session ID 跨工作区读取运行上下文。省略该字段沿用主会话行为。

`/api/agent-profiles/*` 的 `model_config_id` 准入不是权限：续接基线失败的上游对所有
用户、所有角色一律拒绝。系统设置 `blockUnverifiedModelConfigs` 决定未验证的上游是否
可选，修改它需要 `manage_system_config`，但生效范围同样是全体租户。

产品级 Agent 删除前必须先迁移其工作区。渠道账号删除、登出或断开时必须清理/更新
自身连接和绑定，不能影响其他用户或其他账号。

## 4. 工作区 ACL

### 4.1 Access

`canAccessGroup()` 委托 `can(user, resource, 'workspace.use')`：

- 资源先按持久化 `org_id` 定位组织；`org_id` 为 NULL、组织停用、成员 inactive 或
  非成员一律拒绝。
- Home Workspace 仍要求 `created_by === user.id`（个人 Home 边界）。
- 团队工作区要求调用者所在组织持有 `workspace.use`；团队 Host 工作区一律拒绝。
- 旧 IM 记录的组织由 migration 回填，仍无法解析的行默认拒绝。

需要 Access 的典型操作：

- 列表中的工作区投影
- 读取消息与文件
- 发送普通消息
- 查看 Runtime Session、绑定和项目能力
- 打开 Web 终端前的资源检查

Home 的 AgentProfile 归属也是系统不变量：只能绑定同一 owner 的 `is_default`
CommerceAgent。路由在进入 Runtime quiesce 前拒绝迁移，数据库绑定函数再次校验；启动
backfill 会修复旧数据中的错误 Home 绑定。

Host Workspace 在 Access 之外还要求 admin。

### 4.2 Modify

`canModifyGroup()` 要求 `workspace.edit`；个人组织默认只有 owner 持有，团队由岗位决定。
需要 Modify 的典型操作：

- 重命名、切换 Agent、修改执行方式
- stop、interrupt、reset-session、clear-history
- 创建、修改、删除 Runtime Session
- 写入工作区 Skills/MCP
- 修改群聊绑定、激活方式、响应对象和 owner
- `/clear` 的 HTTP 与 WebSocket 分支

Pin 是当前用户自己的偏好，只要求 Access，不修改共享工作区状态。

### 4.3 Delete

Home Workspace 永远不可删除。其他工作区必须持有 `workspace.delete`，删除过程会：

1. 暂停相关序列化键。
2. 停止工作区、Runtime Session 和虚拟任务 Runner。
3. 删除数据库、文件和绑定状态。
4. 仅在提交成功后丢弃被暂停的旧工作；失败则恢复。

渠道来源是独立资源：`unbind_channels=true` 解绑挂载的 IM 会话、直接删除 IM 会话
记录，除了工作区权限还要求在该渠道账号所属组织持有 `channel.manage`，否则按不可
访问返回 404。重绑目标必须存在且与渠道来源同组织；跨租户或失效的旧目标改为解绑，
不会把机器人重新指向别的组织。

自定义 AgentProfile 创建后默认不拥有 Workspace，因此也没有可访问的 Session 或
Workspace Memory。只有 owner 显式新建/迁移非 Home Workspace 才建立归属；迁移时
Memory 随 Workspace 保留，不跨 Workspace 复制。

### 4.4 环境变量

`GET|PUT /api/groups/:jid/env`：

- 必须 Access。
- Host Workspace 必须 admin。
- 非 admin 必须同时是 owner 且拥有 `manage_group_env`。
- admin 仍需先通过工作区 Access，不能借 admin 角色读取其他用户工作区。

### 4.5 Workspace Memory v2

`/api/memory/workspaces/:workspaceJid/items*` 先要求 Login，再按 URL 中的
Workspace JID 执行资源级授权：

| 操作                                       | 权限                                               |
| ------------------------------------------ | -------------------------------------------------- |
| GET 列表、搜索、详情、versions、待确认候选 | `canAccessGroup()`，当前用户必须是 Workspace owner |
| POST、PATCH、DELETE、confirm、reject       | `canModifyGroup()`，当前用户必须是 Workspace owner |

admin 没有跨 owner bypass。目标 Workspace/item 不存在或授权失败均返回 404，不能据此
枚举其他用户的 Workspace 或 Memory。客户端必须使用 `/api/workspaces` 返回的 JID，
不能用 `folder` 绕过资源解析。

Agent Runtime 的 Workspace Memory MCP 还叠加执行上下文策略：

| 执行上下文                         | 读取 | propose 候选 | 创建、更新、忘记、确认/拒绝 |
| ---------------------------------- | ---- | ------------ | --------------------------- |
| 顶层交互式 Main/Runtime Session    | 允许 | 允许         | 按 Workspace ACL            |
| Scheduled Run（group 或 isolated） | 允许 | 允许         | 拒绝                        |
| SDK Task/Spawn Sub-Agent           | 允许 | 允许         | 拒绝                        |

定时任务和 Sub-Agent 即使继承 Workspace owner 身份，也不能写入 active Memory；
它们只能通过 `workspace_memory_propose` 写入 `proposed` 候选，候选在人工确认前不进
入 snapshot、搜索或任何活跃列表。确认和拒绝由 `workspace_memory_review` 提供，只在
顶层交互会话注册，并由 Sub-Agent PreToolUse hook 拒绝。限制由 MCP 暴露面与主进程
IPC broker 共同执行，不能由模型参数扩大权限；候选确认仍要求顶层交互 turn 签发的
HMAC 能力凭证。

### 4.6 CommerceAgent Owner Profile

`GET|PATCH /api/workspaces/:jid/owner-profile` 只接受当前登录用户自己的 Home
Workspace，且目标必须绑定内置默认 CommerceAgent。admin 不具有跨 owner bypass。

Runtime 的权限更严格：

| 上下文                                         | 投影                | 修改                  |
| ---------------------------------------------- | ------------------- | --------------------- |
| Home 内置 CommerceAgent + actual owner turn    | 允许                | 当前 active turn 允许 |
| Home 内置 CommerceAgent + 非 owner 群成员 turn | 拒绝                | 拒绝                  |
| Home 内置 CommerceAgent 普通 Runtime Session   | actual owner 时允许 | 当前 active turn 允许 |
| 自定义 AgentProfile / Scheduled / Task/Spawn   | 拒绝                | 拒绝                  |
| SDK Sub-Agent                                  | 拒绝                | 拒绝                  |

read-only 投影按 host-issued turn ID 精确匹配当前或已接纳的 queued batch；queued owner
身份不能为其他 turn 授权。set/clear/skip 必须匹配当前 active batch。Web sender 必须
等于内部 owner user ID；IM sender 还必须通过强 owner claim 与 provider 原生 ID
规范化比对。称呼和 onboarding 状态不会注入非 owner turn。

旧 `/api/memory/sources`、`/api/memory/search`、`/api/memory/file` 和
`/api/memory/global` 只要求有效登录，但无论角色均返回 410；它们不提供旧文件读取
或兼容写入能力。

### 4.7 组织业务能力与 member 运行身份

组织可以登记业务能力（`org_capabilities`），岗位持有能力授予
（`org_roles.capability_grants`）。授权边界：

- 登记、停用、删除能力与改写岗位授予要求 `org.manage`；授予者只能授出自己持有的
  能力，非通配授予必须指向同组织 active 能力。内置岗位可以改授予，不能改权限点。
- 成员的 IM 原生发送者绑定要求 `org.members.manage`；本人可以只读自己的绑定。
- 团队组织不能登记或授予 `host_skill`，个人组织可以。

生效能力 = 平台层 `resolveEffectiveAgentProfile()` ∩ 组织登记 ∩ 身份授予。
按 kind 独立激活：某类能力一项都没登记时完全透传；登记任意一项后该类成为白名单。
因此零登记组织的生效策略、identity hash 与 ContainerInput 与引入组织能力前完全
一致。整个 MCP Server 未授权时不挂载；已登记但未授予的工具进入 SDK
`disallowedTools`。Runner 内置工具与 SDK 内建工具不经过该层。

`run_as=member` 的 Profile 只能绑定到会话（`agents.agent_profile_id`），不能绑定
工作区、IM 默认挂载或定时任务。运行 actor：

- Web/Runtime Session：会话创建人 `agents.created_by`；发送者必须是创建人本人，
  其他成员发送返回 404。
- IM 私聊：`channel_account_id` + 原生 sender ID 对应的
  `org_member_im_identities`，解析出的用户也必须是创建人。
- IM 群聊与话题：不接受 `run_as=member` 会话，直接拒绝本轮。
- 定时任务：固定服务身份；任务创建与修改时显式校验。
- 无 actor 或来源与创建人不一致：本轮拒绝，不回退 `service`。

会话级 Profile 选择要求会话创建人或工作区 owner，Profile 与会话同组织，并要求
会话是 `conversation` 类型且调用者持有 Profile 的 `agent.use`。

成员被移除或停用后，其已建立的 WebSocket 立即断开，后续请求按无权限资源统一
返回 404。岗位、岗位授予、能力登记或会话 Profile 的变化按修改前后
`identity_hash` 的差异失效受影响的暖 Runner：只有 hash 变化的会话（或其 actor
不再可解析的会话）会被停止，同工作区的其他会话、其他岗位成员与无引用的服务身份
不受影响。

### 4.8 客户服务兜底记录

`/api/support/refund-requests` 和 `/api/support/handoffs` 是只读队列：

| 操作                       | 权限                                                     |
| -------------------------- | -------------------------------------------------------- |
| GET 列表（可跨多个工作区） | `canAccessGroup()`（组织 `workspace.use`），admin 无旁路 |
| `?folder=` 指定无权工作区  | 返回 404，不确认该工作区是否存在                         |

记录按 `(group_folder, org_id)` 读取：只有调用者在该工作区登记所属组织持有
`workspace.use` 时才可见；工作区迁移组织后，旧组织下写入的记录不会对新组织暴露。

Agent 侧写入不经过 Cookie，而是绑定 IPC 目录：

- 工作区固定为投递该 IPC 请求的 `registered_groups.folder`，请求体不能指定。
- `org_id` 取自投递 IPC 的工作区登记（`registered_groups.org_id`）；无法解析组织时
  拒绝写入（`workspace_org_unresolved`）。
- `created_by`、Runtime Session 取自该工作区记录与当前 Agent 会话。
- 来源会话 `chat_jid` 只在它确实属于该工作区时才记录，否则为空。
- 同一工作区同一订单的 `pending` 退款申请与 `queued` 转人工记录各自唯一；这是
  幂等边界，不是跨工作区限制，其他工作区可以独立处理同一订单号。
- 退款申请只表示等待人工审核，不触发任何资金动作；本次没有批准/拒绝接口。
- `create_refund_request` 与 `escalate_to_human` 是 Runner 内置 CommerceAgent MCP
  工具，与其他内置工具一样不经过 4.7 的组织能力授权层。

## 5. 工作区与 Session 渠道绑定

写操作统一要求目标工作区 Modify，同时校验 IM Chat 属于同一用户、同一渠道账号，
并验证会话类型：

| 绑定                  | 允许目标 | 路由                                              |
| --------------------- | -------- | ------------------------------------------------- |
| Workspace Mount       | 群聊     | `/api/groups/:jid/im-binding`                     |
| Runtime Session Mount | 私聊     | `/api/groups/:jid/sessions/:sessionId/im-binding` |
| `/agents` 兼容 Mount  | 私聊     | `/api/groups/:jid/agents/:agentId/im-binding`     |

附加规则：

- `channel_account_id` 必须属于当前用户。
- 账号编码在 JID 中时，必须与数据库记录一致。
- 原生话题容器使用 `thread_map`，不能绑定到一个固定 Session 后吞并所有话题。
- Unbind 必须原子恢复该 Bot 的默认工作区；无法解析默认目标时保留旧绑定并报错。

## 6. 系统和管理权限

| 路由族/操作                                       | 权限                                               |
| ------------------------------------------------- | -------------------------------------------------- |
| Provider、系统容量、Host 集成、注册策略、系统外观 | `manage_system_config`                             |
| 查看 OpenTelemetry 配置                           | `manage_system_config`                             |
| 修改 OpenTelemetry 配置和密钥                     | admin + `manage_system_config`                     |
| Plugin Catalog 手动扫描                           | admin / `manage_system_config` 路径中的 admin 检查 |
| 系统 MCP 写入                                     | admin                                              |
| 用户创建、禁用、恢复、角色与权限                  | `manage_users`                                     |
| 邀请码                                            | `manage_invites`                                   |
| 审计日志和导出                                    | `view_audit_log`                                   |
| `/api/billing/admin/*`                            | `manage_billing`                                   |
| `/api/docker/pull`、运行监控管理                  | `manage_system_config`                             |
| `/api/status/channel-outbox/*` 人工裁决           | `manage_system_config`                             |
| `POST /api/groups/:jid/reset-owner`               | 个人组织：admin；团队 IM：来源 `channel.manage`    |

系统 MCP 默认仅 admin 可用；只有显式设置为 shared 后，普通成员的 Agent 才能进入
有效能力清单。API 不回传 Secret 明文。

CommerceAgent 不提供 Langfuse Trace 查看接口。`manage_system_config` 可配置导出目标；
只有同时具备 `manage_system_config` 的管理员可以修改 OpenTelemetry 开关、地址和密钥；
具备该权限的用户可读取非 Secret 设置。Trace 查看由 Langfuse 项目自身的成员权限决定。
`user_id_hash` 和 `workspace_id_hash`
用于 Trace 搜索与过滤，不构成访问控制。部署者应限制 Langfuse 项目成员，避免未获授权的
用户查看其他用户的 Trace。

## 7. WebSocket

连接建立时把认证用户 ID、角色和 Permission 固定到 Session；每个操作仍重新检查
目标资源。

| 操作                             | 权限                               |
| -------------------------------- | ---------------------------------- |
| `send_message`                   | Access；Host 再加 Host             |
| `send_message` 中的 `/clear`     | Modify；Host 再加 Host             |
| Runtime Session 消息             | Access + Session 属于该 Workspace  |
| `terminal_start`                 | Access；只支持 Container Workspace |
| `terminal_input` / resize / stop | 必须是当前 WebSocket 已拥有的终端  |
| Docker Build 流                  | 对应系统管理权限                   |

不能仅依赖 `terminal_start` 的历史授权；终端 owner 映射和连接关闭清理是协议的一部分。

## 8. IM 响应对象与激活

渠道消息先执行响应对象检查，再执行 @/话题激活：

| 策略                             | 行为                             |
| -------------------------------- | -------------------------------- |
| `audience_mode=everyone`         | 所有允许成员可以触发             |
| `audience_mode=owner_only`       | 只有 `owner_im_id` 可以触发      |
| `activation_mode=always`         | 无需 @                           |
| `activation_mode=when_mentioned` | 需要首次 @，原生话题激活后可继续 |
| `activation_mode=disabled`       | DM 和群聊都停止响应              |

响应对象和激活方式是独立维度。Legacy `owner_mentioned` 读取时会规范化为
`audience_mode=owner_only + activation_mode=when_mentioned`。

Owner Claim：

- 可信的 1:1 私聊可以从第一条持久化人类消息学习 owner。
- 未认领群聊不会让“第一个发命令的人”自动成为 owner。
- 群聊用 `/owner_mention` 显式认领。
- `/release_owner` 清除 owner 与 allowlist，并把 legacy `owner_mentioned` 降级。
- `reset-owner` 是 owner 离群/换号后的 break-glass。个人组织保留平台 admin 门禁；
  团队 IM 只承认渠道来源组织的 `channel.manage`，平台角色本身不能跨团队重置，
  资源归属无法解析时统一 404。

## 9. IM 命令

命令由主进程 `handleCommand()` 处理，不经过 Web Middleware，但使用渠道 sender ID
执行独立 Owner Gate。

| 命令                                 | 权限                                         |
| ------------------------------------ | -------------------------------------------- |
| `/list`、`/ls`、`/status`、`/where`  | 只读                                         |
| `/recall`、`/rc`                     | 只读，带节流                                 |
| `/allowlist`                         | 只读                                         |
| `/clear`、`/bind`、`/unbind`、`/new` | IM Owner                                     |
| `/sw`、`/spawn`                      | IM Owner                                     |
| `/release_owner`                     | IM Owner                                     |
| `/owner_mention`                     | 未认领群的 bootstrap，不可被 Owner Gate 锁死 |
| `/allow`、`/disallow`                | Handler 内检查 IM Owner                      |
| `/require_mention`                   | Handler 内按当前 owner/策略检查              |

不同 Provider 的原生 sender ID namespace 不得混用。例如 QQ C2C 与 Group 使用不同
ID 空间；owner 比对必须使用渠道适配器传入的规范化 ID。

## 10. MCP 与 Agent 侧操作

Agent MCP 调用没有 Cookie，但必须携带由主进程创建的运行上下文：

- `ownerUserId`
- Workspace/Session 身份
- IPC 目录
- 当前 `ChannelTurnContext`
- Agent Profile 和能力 Manifest

消息、图片和文件工具必须限制在授权的 Session 或当前 Turn 路由。跨工作区操作必须
经过主进程 owner 检查；不能根据 Agent 文本参数自行扩大范围。

定时任务：

- Agent 任务继承创建者、Workspace 和 Agent 身份。
- Script 任务仅允许 admin 的 Host Workspace。
- `adminHostOnlyMode` 仅允许 admin 配置；开启后 active admin 拥有的 Workspace
  与任务强制使用 Host，所有 Container 写入入口都会拒绝。member 始终保留
  Container 隔离。
- `group` 模式注入主 Session；`isolated` 使用独立 Session、IPC 和运行记录。
- 立即运行使用 idempotency key；取消只影响对应 Run。

定时任务的 IPC/MCP 面授权与 Web 面同源，均为 `canAccessGroup`，**admin 不提供
全局旁路**：

- 判定实现在 `src/task-acl.ts`，覆盖 `schedule_task`、`pause_task`、
  `resume_task`、`cancel_task`、`update_task`、`run_task_now`、`stop_task_run`、
  `restore_task`、`list_task_runs` 以及 `list_tasks` 的可见性过滤。
- 允许两条路径：目标是 Agent 自身工作区目录；或该工作区属主同样拥有目标群组。
- `isAdminHome` 只保留为能力判定（Script 任务、Host 执行模式），不参与工作区范围
  判定。原因：admin Home Agent 是会接触不可信内容的 LLM，而任务 `prompt` 会被按
  计划重放、以 Bot 身份在目标会话发言、并计费到目标工作区。
- 任务 `prompt` 属于用户内容，因此 `list_tasks` 不允许跨租户枚举。

## 11. 修改 ACL 的验证要求

任何 ACL 修改至少补充以下测试维度：

1. owner 成功。
2. 非 owner 被拒绝。
3. admin 是否应该绕过必须显式测试；默认不绕过。
4. Host/Container 分支。
5. 资源不存在与跨用户资源的返回值。
6. 多渠道账号不能串用凭据或绑定。
7. HTTP、WebSocket、IM、MCP 的同一动作保持一致。
8. 失败路径不留下半写绑定、陈旧 Runner 或已推进游标。

相关现有测试集中在：

- `tests/routes-*-acl.test.ts`
- `tests/owner-gate.test.ts`
- `tests/im-owner-gate.test.ts`
- `tests/im-audience-policy.test.ts`
- `tests/channel-binding-rest-contract.test.ts`
- `tests/channel-account-*.test.ts`
- `tests/mcp-runtime-secret-boundary.test.ts`
- `tests/customer-support-store.test.ts`
- `tests/routes-support-org-scope.test.ts`
- `tests/host-execution-policy.test.ts`
