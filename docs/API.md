# CommerceAgent Web API

本文档记录当前公开路由族和主要端点。请求/响应 Schema 以对应的
`src/routes/*.ts`、`src/schemas.ts` 和前端 API 调用为准。

## 约定

- API 默认前缀为 `/api`，WebSocket 为 `/ws`。
- 除明确标记 Public 的接口外，均需要有效的 CommerceAgent Cookie Session。
- 资源接口还会执行 owner、角色、Permission、Host 执行权限等检查，见
  [ACL 权限矩阵](ACL-MATRIX.md)。
- 其他用户的资源通常以 `404` 返回，避免泄漏资源是否存在。
- Secret 写入后加密保存；读取 API 只返回脱敏值或“是否已配置”状态。

## 路由模块

| 前缀                               | 实现                             | 用途                          |
| ---------------------------------- | -------------------------------- | ----------------------------- |
| `/api/auth`                        | `src/routes/auth.ts`             | 初始化、登录、账户、设备      |
| `/api/groups`                      | `src/routes/groups.ts`           | 工作区兼容模型、消息和环境    |
| `/api/groups`                      | `src/routes/files.ts`            | 工作区文件                    |
| `/api/groups`                      | `src/routes/agents.ts`           | Runtime Session 与渠道绑定    |
| `/api/groups`                      | `src/routes/workspace-config.ts` | 项目 Skills/MCP               |
| `/api/workspaces`                  | `src/routes/workspaces.ts`       | Agent-first 工作区投影        |
| `/api/agent-profiles`              | `src/routes/agent-profiles.ts`   | 产品级 Agent                  |
| `/api/orgs`                        | `src/routes/orgs.ts`             | 组织、成员、岗位与邀请        |
| `/api/channel-accounts`            | `src/routes/channel-accounts.ts` | 多渠道账号                    |
| `/api/config`                      | `src/routes/config.ts`           | Provider、系统与兼容渠道配置  |
| `/api/tasks`                       | `src/routes/tasks.ts`            | 定时任务和运行                |
| `/api/support`                     | `src/routes/support.ts`          | 退款申请与转人工队列          |
| `/api/memory`                      | `src/routes/memory.ts`           | Workspace Memory v2           |
| `/api/skills`                      | `src/routes/skills.ts`           | 用户 Skills                   |
| `/api/mcp-servers`                 | `src/routes/mcp-servers.ts`      | 用户/系统 MCP                 |
| `/api/plugins`                     | `src/routes/plugins.ts`          | Plugin Catalog 与用户启用状态 |
| `/api/usage`                       | `src/routes/usage.ts`            | Token 用量                    |
| `/api/billing`                     | `src/routes/billing.ts`          | 订阅、余额和计费管理          |
| `/api/admin`                       | `src/routes/admin.ts`            | 用户、邀请和审计              |
| `/api/bug-report`                  | `src/routes/bug-report.ts`       | 脱敏问题报告                  |
| `/api/browse`                      | `src/routes/browse.ts`           | Host 目录选择                 |
| `/api`                             | `src/routes/monitor.ts`          | 健康、状态和 Docker 构建      |
| `/api/messages`、`/api/follow-ups` | `src/web.ts`                     | 消息发送和 Follow-up          |

## 组织与岗位

多租户组织模型以 `organizations` 为租户边界，岗位权限由 `org_roles.permissions`
决定。个人组织 ID 为 `personal:<userId>`，固定本人且不开放邀请或转让；团队组织可
邀请成员并按岗位授权。资源授权统一走 `src/org-acl.ts` 的 `can()`，`org_id` 为
NULL、资源不存在或调用者无权时统一返回 `404`。

| 路由                                                                  | 方法   | 权限                                   |
| --------------------------------------------------------------------- | ------ | -------------------------------------- |
| `/api/orgs`                                                           | GET    | Login，只列自己已加入的 active 组织    |
| `/api/orgs`                                                           | POST   | Login，创建团队组织并成为 owner        |
| `/api/orgs/current`                                                   | GET    | Login，`?orgId=` 或个人默认组织        |
| `/api/orgs/:orgId`                                                    | GET    | 已加入组织                             |
| `/api/orgs/:orgId/members`                                            | GET    | `org.members.manage`                   |
| `/api/orgs/:orgId/invites`                                            | POST   | `org.members.manage`，一次性、带时效   |
| `/api/orgs/invites/redeem`                                            | POST   | Login，消费组织邀请码后成为成员        |
| `/api/orgs/:orgId/members/:userId`                                    | PATCH  | `org.members.manage`，不能改 owner     |
| `/api/orgs/:orgId/members/:userId`                                    | DELETE | `org.members.manage`，不能移除 owner   |
| `/api/orgs/:orgId/transfer-ownership`                                 | POST   | 仅团队组织现任 owner                   |
| `/api/orgs/:orgId/roles`                                              | GET    | `org.members.manage`                   |
| `/api/orgs/:orgId/roles/:roleId`                                      | GET    | `org.members.manage`                   |
| `/api/orgs/:orgId/roles`                                              | POST   | `org.manage`，仅自定义岗位             |
| `/api/orgs/:orgId/roles/:roleId`                                      | PATCH  | `org.manage`，仅自定义岗位             |
| `/api/orgs/:orgId/roles/:roleId`                                      | DELETE | `org.manage`；内置或在用岗位返回 `409` |
| `/api/orgs/:orgId/capabilities`                                       | GET    | `org.manage`                           |
| `/api/orgs/:orgId/capabilities`                                       | POST   | `org.manage`，登记 active 能力         |
| `/api/orgs/:orgId/capabilities/:id`                                   | PATCH  | `org.manage`，`risk` / `status`        |
| `/api/orgs/:orgId/capabilities/:id`                                   | DELETE | `org.manage`                           |
| `/api/orgs/:orgId/roles/:roleId/capability-grants`                    | PUT    | `org.manage`，内置岗位可改 grants      |
| `/api/orgs/:orgId/members/:userId/im-identities`                      | GET    | `org.members.manage` 或本人            |
| `/api/orgs/:orgId/members/:userId/im-identities`                      | POST   | `org.members.manage`                   |
| `/api/orgs/:orgId/members/:userId/im-identities/:accountId/:senderId` | DELETE | `org.members.manage`                   |

`GET /api/orgs/current` 用 `?orgId=` 选择当前组织，解析规则与
`getOrgIdForRequest` 一致（省略时为个人组织，无法使用或已不是成员时返回 `404`，
不回退其他组织）。响应包含 `org`、`member`、`role`、`permissions`、
`available_permissions`、`grantable_role_ids`，以及仅在调用者持有 `agent.edit`
或 `org.manage` 时返回的 `capability_options`（同组织 active 能力的
`ref` / `kind` / `risk`）。`grantable_role_ids` 是调用者能授出且可分配的岗位；
owner 岗位与其他超出租户权限的岗位不出现。`GET /api/orgs/:orgId/members`
在成员行上附带 `username`、`display_name`、头像、`user_status` 以及岗位的
`role_key` / `role_name`，owner 排在首位；权限仍只由 `org.members.manage` 决定。

岗位权限点：控制面 `org.manage`、`org.members.manage`、`org.billing.view`、
`org.billing.manage`、`workspace.create`、`workspace.edit`、`workspace.delete`、
`agent.edit`、`agent.publish`、`channel.manage`、`task.manage`、`memory.manage`、
`usage.view`；使用面 `workspace.use`、`agent.use`。内置岗位为 `owner`、`admin`、
`operator`、`support`。组织邀请码与平台报名邀请码双向隔离。

组织能力引用只有一套格式：`skill:<id>`、`host_skill:<id>`、`mcp:<scope>:<id>`、
`mcp:<scope>:<id>#<tool>`，授予可使用 `skill:*`、`host_skill:*`、`mcp:*`。
`org_capabilities.ref`、`org_roles.capability_grants` 与
`agent_profiles.service_grants` 共用该格式；不提供 `system:<id>` 等第二套写法。
MCP Server 级授予覆盖同 Server 的工具级引用；工具级授予可单独挂载该 Server，
未授予的已登记工具进入运行时的 `disallowedTools`。某类能力从未登记时该类完全
透传；登记任意一项后该类成为白名单。团队组织不能登记或授予 `host_skill`。

组织修改（成员岗位、岗位 grants、组织能力登记、Profile 的 `run_as` /
`service_grants`）会在提交前后各停止一次受影响的暖 Runner。受影响集合不按静态
字段判断，而是对每个候选会话分别用修改前与修改后的 Effective Capability 计算
`identity_hash`：只有 hash 变化的会话（或其成员身份变得无法解析的会话）会被
停止，其他角色、无引用能力的工作区与任务不受影响。提交成功但提交后清理失败时
返回 `503`，响应带 `persisted: true`、`retryable: true`，受影响的队列保持
fail-closed；重试同一请求即可重新清理并解除。成功响应里的
`invalidated_runtime_jids` 是本次失效的运行时数量。成员被移除或停用后，其 WebSocket
会立即断开，后续请求按无权限资源统一返回 `404`。

## 认证

Public：

- `GET /api/auth/status`
- `POST /api/auth/setup`，仅用户表为空时可用
- `POST /api/auth/login`
- `GET /api/auth/register/status`
- `POST /api/auth/register`
- `GET /api/auth/avatars/:filename`

登录后：

- `POST /api/auth/logout`
- `GET /api/auth/me`
- `PUT /api/auth/profile`
- `PUT /api/auth/password`
- `GET /api/auth/sessions`
- `DELETE /api/auth/sessions/:id`
- `POST /api/auth/avatar`

## 工作区、消息和运行控制

- `GET|POST /api/groups`；`GET` 接受可选 `?orgId=`（`getOrgIdForRequest`），
  只返回该组织内调用者可访问的工作区。组织不可用或调用者已不是成员时返回
  `404`，客户端应重置为个人组织，不能静默回退到其他组织。
- `PATCH|DELETE /api/groups/:jid`
- `PATCH /api/groups/:jid/agent-profile`
- `POST /api/groups/:jid/stop`
- `POST /api/groups/:jid/interrupt`
- `POST /api/groups/:jid/reset-session`
- `POST /api/groups/:jid/clear-history`，重建工作区内容：永久清除聊天、
  Runtime Session、子对话、工作目录及 Workspace Memory（含版本历史和
  Home Owner Profile），关联定时任务停止并移入回收站；保留工作区外壳、
  `data/extra/` 和任务运行历史
- `POST /api/groups/:jid/reset-owner`，admin break-glass
- `GET /api/groups/:jid/messages`

## 系统设置与 OpenTelemetry

`GET|PUT /api/config/system` 受 `manage_system_config` 权限保护。OpenTelemetry 字段的
修改还要求调用者角色为 admin；其他系统配置仍按原权限策略处理。系统设置响应包含
`blockUnverifiedModelConfigs`（默认 `false`：Agent 仍可选择尚未验证续接的上游，
只在响应里带提示；`true` 时只有续接基线已验证的上游可以作为 Agent 的模型配置），
`memoryExtractionEnabled`（默认 `true`）和 `memoryExtractionIdleMs`（默认
`900000`，允许 60000–86400000 毫秒，单位为毫秒）控制候选记忆的自动提炼；两者
不涉及 Secret，任何拥有 `manage_system_config` 的用户都可以修改，
`observabilityEnabled`、`observabilityEndpoint`、`observabilityPublicKey`、
`observabilitySampleRate`、`observabilityIncludeContent` 和只读的
`observabilityHasSecretKey`。写入请求可带 `observabilitySecretKey`；Secret Key
只写入本机 AES-256-GCM 加密文件，读取响应永远不会返回它。该设置遵循
Web 持久配置优先于 `COMMERCEAGENT_OTEL_*` 环境变量，环境变量优先于代码默认值。

默认关闭。开启后通过 OTLP/HTTP 向配置的 Langfuse 根地址发送 trace，路径为
`/api/public/otel/v1/traces`，使用 Basic Auth（用户名为 Public Key，密码为
Secret Key）。公网地址必须使用 HTTPS；HTTP 仅允许 `localhost` 和 `127.0.0.1`
用于本机调试。不要求特定部署形态，可使用 Langfuse 云版或自托管实例。

trace 记录运行 ID、轮次 ID、工作区与用户 ID 的 SHA-256 哈希、Profile 版本、模型名、
工具名、Token、耗时、错误类别和 `run_finished.reason`。每次**轮次**按采样率独立
抽样，同一会话的不同轮次可能有不同的采样结果。默认不导出正文、工具参数或工具返回。
只有显式开启 `observabilityIncludeContent` 后，才会导出经过脱敏的用户输入、助手输出、
工具输入和工具返回；API Key、Endpoint、常见第三方令牌、手机号、邮箱、身份证号、银行卡号、
IP 地址、地址、收件人/客户字段、Cookie 和令牌会在本机移除或替换后再进入 span。如果
脱敏后仍命中高风险模式，正文会降级为只发送原文长度和 SHA-256。正文脱敏是尽力而为，
不保证识别所有自由文本中的个人信息（例如未标注的人名）；处理真实客户数据的生产环境
建议保持元数据模式，不开启正文上报。导出异步执行；导出失败不会影响 Agent 回复或
usage/计费记录，只增加进程内失败计数并输出一次不含端点、凭据和 payload 的分类日志。

CommerceAgent 不提供 Langfuse Trace 浏览路由。`manage_system_config` 用户可配置目标
地址和密钥；Trace 查看权限由目标 Langfuse 项目的成员权限控制。由于同一项目内的哈希
标识只用于筛选，不是授权边界，部署者应将项目查看权限限制给获准的运维人员。

Langfuse 可使用云版或自托管实例；CommerceAgent 只需要对应项目的 API 地址、Public Key
和 Secret Key。benchmark 的 `bench:langfuse-drafts` 命令是只读回流工具，只查询元数据与
评分字段，不读取 trace 正文、工具参数/返回或评分评论；输出仅为被 Git 忽略的空白结构草稿，
不会写入业务用例或 holdout。需要正文时，必须由人工在受控环境中另行补全并完成脱敏审核。

- `DELETE /api/groups/:jid/messages/:messageId`
- `GET|PUT /api/groups/:jid/env`
- `GET|PUT /api/groups/:jid/mcp`，仅兼容旧客户端
- `POST /api/messages`
- `GET /api/follow-ups`
- `POST /api/follow-ups/:messageId/action`

`POST /api/messages` 可以携带 Web 附件和 Runtime Session 标识。`/clear` 会进入与
`reset-session` 相同的 owner 级破坏性检查。

`POST /api/groups` 和 `PATCH /api/groups/:jid` 接受 `interaction_mode`
（`assistant` 或 `proactive`），两者的响应体都会回显当前值。该字段存放在
Workspace↔AgentProfile 绑定行上，因此：仅 `web:` 前缀工作区可修改，否则 403；
工作区没有 AgentProfile 绑定时返回 409 `WORKSPACE_AGENT_PROFILE_MISSING`。
它与 `execution_mode` 共享同一道 quiesce 边界，暖 Runner 只能观察到旧契约或新
契约；停机失败返回 503 并带 `persisted` 标记。

Home Workspace 固定归属当前用户的内置 CommerceAgent。尝试通过
`PATCH /api/groups/:jid/agent-profile` 将 Home 迁移到自定义 Agent 时返回：

```json
{
  "error": "Home Workspace 始终属于内置 CommerceAgent，不能迁移到自定义智能体",
  "code": "HOME_WORKSPACE_AGENT_IMMUTABLE"
}
```

HTTP 状态为 409；请求不会停止现有 Runner，也不会修改绑定。

创建 Docker 工作区时，当前有效的管理员可以在 `POST /api/groups` 中提交
`additional_mounts`（最多 8 项）：

```json
{
  "name": "数据分析",
  "execution_mode": "container",
  "additional_mounts": [
    {
      "host_path": "/srv/datasets",
      "container_path": "datasets",
      "readonly": true
    }
  ]
}
```

`host_path` 是 CommerceAgent/Docker 守护进程所在服务器上的绝对目录，不是浏览器
所在设备的目录；`container_path` 是 `/workspace/extra/` 下的相对路径。来源目录
必须通过 `config/mount-allowlist.json`，目标不能重复、嵌套、穿越或覆盖运行时
保留目录。普通用户、停用管理员和 host 模式请求都会被拒绝。权限、allowlist、
真实路径与目录类型会在每次容器启动前重新校验，因此管理员被降权、目录被删除、
符号链接被替换或策略收紧后，旧配置不会继续生效。管理界面使用
`GET /api/browse/directories?purpose=mount` 浏览服务器目录；未配置有效 allowlist
时该入口 fail-closed。

## 文件

- `GET|POST /api/groups/:jid/files`
- `POST /api/groups/:jid/files/open-directory`
- `GET /api/groups/:jid/files/download/:path`
- `GET /api/groups/:jid/files/preview/:path`
- `GET|PUT /api/groups/:jid/files/content/:path`
- `DELETE /api/groups/:jid/files/:path`
- `POST /api/groups/:jid/directories`

路径必须位于目标工作区允许范围内；系统目录、路径穿越和不安全符号链接会被拒绝。

## Runtime Session 与渠道绑定

推荐使用 `/sessions` 语义：

- `GET|POST /api/groups/:jid/sessions`
- `PATCH|DELETE /api/groups/:jid/sessions/:sessionId`
- `PUT /api/groups/:jid/sessions/:sessionId/im-binding`
- `DELETE /api/groups/:jid/sessions/:sessionId/im-binding/:imJid`

`/agents` 是同一模型的历史兼容别名：

- `GET|POST /api/groups/:jid/agents`
- `PATCH|DELETE /api/groups/:jid/agents/:agentId`
- `PUT /api/groups/:jid/agents/:agentId/im-binding`
- `DELETE /api/groups/:jid/agents/:agentId/im-binding/:imJid`

群聊绑定到工作区：

- `POST /api/groups/:jid/im-groups/sync`
- `GET /api/groups/:jid/im-groups`
- `PUT /api/groups/:jid/im-binding`
- `DELETE /api/groups/:jid/im-binding/:imJid`

约束：

- 工作区绑定只接受群聊。
- Runtime Session 绑定只接受私聊。
- 飞书话题群和需要 @ 激活的普通群使用 `thread_map`，每个原生上下文映射独立
  Runtime Session。
- 请求必须携带或解析出正确的 `channel_account_id`，不能跨机器人账号绑定。

## Agent Profiles

- `GET|POST /api/agent-profiles`
- `POST /api/agent-profiles/generate`
- `PATCH|DELETE /api/agent-profiles/:id`
- `POST|DELETE /api/agent-profiles/:id/avatar`
- `POST /api/agent-profiles/:id/refine-prompt`
- `GET /api/agent-profiles/:id/workspaces`
- `GET /api/agent-profiles/:id/prompt-versions`
- `POST /api/agent-profiles/:id/prompt-versions/:version/restore`
- `POST /api/agent-profiles/:id/effective-capabilities`
- `PUT /api/groups/:jid/agents/:agentId/agent-profile`（会话级 AgentProfile 选择）

### 运行身份与组织上限

`POST` / `PATCH` 接受 `run_as`（`service` | `member`，默认 `service`）与
`service_grants`（能力引用数组，最多 200 项）。`service_grants` 中的非通配引用必须
是该 Profile 所属组织已登记且启用的能力；`host_skill` 在团队组织被拒绝；
`run_as=member` 时 `service_grants` 只能为空。

`GET /api/agent-profiles?orgId=` 对没有 `agent.edit` 的岗位返回精简投影：其中包含
`run_as` 与基础展示字段，供会话级 Profile 选择使用；提示词、运行策略与
`service_grants` 仍只对编辑者可见。`GET /api/groups/:jid/agents` 的会话行包含
`created_by` 与 `agent_profile_id`，页面据此展示当前选择并交给后端判定切换权限。

`member` 型 Profile 只能用于会话级选择（`PUT /api/groups/:jid/agents/:agentId/agent-profile`），
工作区绑定、IM 默认挂载和定时任务都拒绝 `member` 型：工作区没有逐轮 actor，
定时任务固定使用服务身份。运行时的 actor 来源为：Web/Runtime Session 的创建人；
IM 私聊的 `org_member_im_identities` 原生发送者；缺失 actor 时本轮拒绝，不回退
`service`。会话级选择要求会话创建人或工作区 owner，且 Profile 与会话同组织。

生效能力先经过平台层 `resolveEffectiveAgentProfile()`，再与组织登记、岗位授予
求交集。`POST .../effective-capabilities` 返回的 `preview.org` 包含
`active`、`managedKinds`、`runAs`、`actorRole`、`blocked[]` 与 `disallowedTools[]`，
被拦截项在 `skills.entries` / `mcp.entries` 上标注
`unavailableReason: "org_not_registered" | "not_granted"`。

### 模型配置续接准入

`GET /api/agent-profiles` 的 `model_configs[]` 包含
`session_continuity: { status, checkedAt, bidirectionalProviderIds }`。`status` 为
`verified`（该上游已验证可以续接自己产生的会话）、`unverified`（没有与当前上游
指纹匹配的实测结果）或 `failed`（基线实测未通过）。该对象只包含状态、检查时间和
上游 id，不包含 Base URL、模型名或任何凭据。

`POST /api/agent-profiles` 与 `PATCH /api/agent-profiles/:id` 的 `model_config_id`
按以下规则准入：

- 上游基线 `failed`：一律拒绝，返回 400
  `{ error, code: "session_continuity_failed", session_continuity }`。
- 上游基线 `unverified`：默认允许，响应额外带
  `warnings: [{ code: "session_continuity_unverified", message }]`。
  当系统设置 `blockUnverifiedModelConfigs` 为 `true` 时改为拒绝，返回 400
  `{ error, code: "session_continuity_unverified", session_continuity }`。

`effective-capabilities` 返回 PromptPlan、Skill/MCP Manifest、上下文预算和最近一次
脱敏运行快照，用于对比“配置预期”与“SDK 实际加载”。

请求可携带 `workspace_jid`；同时携带 `runtime_session_id` 时返回该 Runtime Session
的快照，省略时返回主会话快照。工作区必须属于当前用户及目标 Profile，Session 必须属于
该工作区；缺少工作区或 Session ID 类型错误返回 400，Session 不存在或属于其他工作区返回 404。

Runtime Session 的实时 `new_message.message.provider_failure=true` 表示宿主确认的上游失败回复；
该字段用于区分失败通知和正常业务答案，不改变 `run_finished` 的生命周期语义。

`POST /api/agent-profiles` 只创建隔离的 AgentProfile。它不会隐式创建 Workspace、
Session 或 Memory，也不会绑定/复制 Home Workspace。用户必须在创建 Workspace 时
显式选择它，或通过上面的非 Home Workspace 迁移接口建立归属。内置 CommerceAgent 的
代码级平台身份不存放在这些可编辑的 Prompt 字段中，自定义 Agent 不会继承。

## Agent-first 工作区投影

- `GET /api/workspaces`
- `GET /api/workspaces/mounts`
- `GET /api/workspaces/:jid`
- `GET /api/workspaces/:jid/runtime-sessions`
- `GET /api/workspaces/:jid/channel-mounts`

这些接口是 `registered_groups` 兼容存储之上的只读产品投影。

### CommerceAgent Owner Profile

- `GET /api/workspaces/:jid/owner-profile`
- `PATCH /api/workspaces/:jid/owner-profile`

只允许该用户不可删除的 Home Workspace、内置默认 CommerceAgent AgentProfile 和实际
owner。无权访问、自定义 Agent 或非 Home 目标统一返回 404。

PATCH 使用 action 联合类型：

```json
{
  "action": "set",
  "preferredAddress": "小何",
  "expectedRevision": 0,
  "idempotencyKey": "owner-address-first-set"
}
```

首次设置的 `expectedRevision` 可省略或为 `0`；已有/已清空值必须先 GET，并携带返回
的当前 `revision`。修改成功会在同一事务中完成 onboarding。清空不会重置冷启动：

```json
{
  "action": "clear",
  "expectedRevision": 3,
  "idempotencyKey": "owner-address-clear-3"
}
```

owner 明确拒绝首次设置时可提交
`{"action":"skip","expectedOnboardingRevision":1}`。CAS 过期或从未设置却执行 clear
返回 409 `revision_conflict`；重复 idempotency key 对应不同请求返回 409。

称呼底层复用保留的 Workspace Memory revision/provenance/audit/outbox，但不属于
通用 Memory API：`happyclaw.owner.preferred_address` 不能通过通用接口创建、更新或
忘记，也不会出现在通用读取、搜索、versions 或 Runtime snapshot 中。

## 工作区项目能力

- `GET /api/groups/:jid/workspace-config/skills`
- `POST /api/groups/:jid/workspace-config/skills/install`
- `PATCH|DELETE /api/groups/:jid/workspace-config/skills/:id`
- `GET|POST /api/groups/:jid/workspace-config/mcp-servers`
- `PATCH|DELETE /api/groups/:jid/workspace-config/mcp-servers/:id`

读操作要求访问工作区，写操作要求工作区 owner。

## 渠道账号

- `GET|POST /api/channel-accounts`
- `GET|PATCH|DELETE /api/channel-accounts/:id`
- `POST /api/channel-accounts/:id/test`
- `POST /api/channel-accounts/:id/toggle`
- `POST /api/channel-accounts/:id/onboarding`
- `GET /api/channel-accounts/:id/onboarding/status`
- `POST /api/channel-accounts/:id/onboarding/verify`
- `POST /api/channel-accounts/:id/pairing-code`
- `GET /api/channel-accounts/:id/paired-chats`
- `DELETE /api/channel-accounts/:id/paired-chats/:jid`
- `POST /api/channel-accounts/:id/disconnect`
- `POST /api/channel-accounts/:id/logout`

账号严格按 `owner_user_id` 隔离。同一 Provider 可以有多个账号，每个账号可以选择
默认工作区。

## Provider 与系统配置

Provider：

- `GET /api/config/claude`
- `GET|POST /api/config/claude/providers`
- `PATCH|DELETE /api/config/claude/providers/:id`
- `PUT /api/config/claude/providers/:id/secrets`
- `POST /api/config/claude/providers/:id/toggle`
- `POST /api/config/claude/providers/:id/reset-health`
- `GET /api/config/claude/providers/health`
- `GET /api/config/claude/providers/:id/usage`
- `PUT /api/config/claude/balancing`
- `POST /api/config/claude/apply`
- `POST /api/config/claude/oauth/start`
- `POST /api/config/claude/oauth/callback`
- `PUT /api/config/claude/custom-env`

`GET /api/config/claude/providers` 返回的每个上游都带
`sessionContinuity: { status, checkedAt, bidirectionalProviderIds }`，语义见
`docs/session-continuity.md`。其中 `bidirectionalProviderIds` 只列出可以与该上游
双向续接的其他上游 id。

系统：

- `GET|PUT /api/config/system`
- `GET|PUT /api/config/host-integration`，仅 admin；包含
  `adminHostOnlyMode`。从 `false` 切到 `true` 时会停稳管理员工作区运行器，并把
  active admin 拥有的工作区和定时任务持久迁移为 Host；普通成员数据不变
- `GET /api/config/external-resources`
- `GET /api/config/external-resources/rule`
- `GET|PUT /api/config/registration`
- `GET|PUT /api/config/appearance`
- `GET /api/config/appearance/public`，Public
- `POST|DELETE /api/config/appearance/avatar`

Legacy 渠道 facade 位于 `/api/config/user-im/*`，涵盖飞书、Telegram、QQ、钉钉、
微信、Discord 和 WhatsApp。它们继续服务旧数据和旧客户端；新 UI 与新功能使用
`/api/channel-accounts`。

系统级 `/api/config/feishu` 和 `/api/config/telegram` 也只保留兼容用途。

## 定时任务

- `GET|POST /api/tasks`
- `PATCH|DELETE /api/tasks/:id`
- `POST /api/tasks/:id/restore`
- `POST /api/tasks/:id/runs`
- `GET /api/tasks/:id/runs`
- `GET /api/tasks/runs/:runId`
- `POST /api/tasks/runs/:runId/cancel`
- `POST /api/tasks/:id/run`，旧立即运行入口
- `GET /api/tasks/:id/logs`，旧日志入口
- `POST /api/tasks/ai`
- `POST /api/tasks/parse`

写入使用 revision 或 idempotency key 防止并发覆盖和重复运行。运行状态与通知状态
分开持久化；通知失败不会重新执行任务主体。

任务定义不设置每用户数量配额。`prompt` 与 `script_command` 有长度上限，AI 输入
和解析结果、REST 与 MCP `schedule_task` / `update_task` 使用同一组上限，超出即
拒绝。

PATCH 修改 `chat_jid` 时会同时更新任务的具体 `delivery_route_jid`。已经物化的 Run
在 `definition_snapshot` 中冻结原投递路由，不会因后续任务编辑而切换目标。

## 客户服务兜底

Agent 运行时的退款申请和转人工记录由 MCP 工具写入，Web 只提供只读查询：

- `GET /api/support/refund-requests`
- `GET /api/support/handoffs`

查询参数：`folder`（限定单个工作区，无权访问返回 404）、`status`（非法值返回
400）、`limit`（1–200，默认 50）。两个接口只返回当前用户 `canAccessGroup`（组织
`workspace.use`）可访问的工作区，并且记录的 `org_id` 必须与该工作区登记的组织一致；
admin 没有跨组织旁路。

数据来源：

- `create_refund_request` 写入 `refund_requests`，状态固定从 `pending` 开始，等待
  人工审核。同一工作区同一订单只允许一条 `pending` 记录，重复申请返回
  `duplicate_refund_request` 且不新增记录。
- `escalate_to_human` 写入 `human_handoffs`，状态从 `queued` 开始。同一订单重复
  升级返回已有记录，不重复入队。

两者的工作区、`org_id`、`created_by`、Runtime Session 与来源会话都由主进程根据
IPC 目录推导，请求体不能指定。退款申请不代表资金到账；本次不提供审核、批准、拒绝或关闭
接口。

## Skills、MCP 和 Plugins

Skills：

- `GET /api/skills`
- `GET /api/skills/search`
- `GET /api/skills/search/detail`
- `POST /api/skills/import/git`
- `POST /api/skills/import/archive`
- `GET|PATCH|DELETE /api/skills/:id`
- `DELETE /api/skills/user-all`
- `POST /api/skills/install`
- `POST /api/skills/:id/reinstall`

MCP：

- `GET|POST /api/mcp-servers`
- `GET|PATCH|DELETE /api/mcp-servers/:id`
- `POST /api/mcp-servers/sync-host`

Plugins：

- `GET /api/plugins`
- `PATCH /api/plugins/enabled/:pluginFullId`
- `POST /api/plugins/materialize`
- `DELETE /api/plugins/marketplaces/:name`，只清理调用者自己的启用引用
- `GET /api/plugins/commands`
- `GET /api/plugins/catalog`
- `GET /api/plugins/catalog/marketplaces/:mp`
- `POST /api/plugins/catalog/scan`，admin

已删除的旧 Plugin 接口不得重新引用：

- `POST /api/plugins/sync-host`
- `GET /api/plugins/available-on-host`

## Workspace Memory v2

Workspace Memory 是 Workspace 范围内、跨 Session 复用的结构化知识。客户端必须先从
`GET /api/workspaces` 的 `workspaces[].jid` 取得 Workspace JID，再把它作为
`:workspaceJid`；不能使用 `folder` 代替。路径参数需要 URL 编码。

### 读取与搜索

- `GET /api/memory/workspaces/:workspaceJid/items`
  - Query：`status`、`kind`、`limit=1..100`、`cursor` 均可选。
  - 返回 `{ storeRevision, items, nextCursor }`。
- `GET /api/memory/workspaces/:workspaceJid/items/search`
  - Query：必填 `q`，可选 `kind`、`limit=1..100`。
  - 返回 `{ storeRevision, hits: [{ item, rank, snippet, searchKeyHits }] }`。
    `searchKeyHits` 是命中的检索关键词数量，`rank` 已把它折算进 0–1 分数。
- `GET /api/memory/workspaces/:workspaceJid/items/:itemId`
  - 返回 `{ storeRevision, item }`。
- `GET /api/memory/workspaces/:workspaceJid/items/:itemId/versions`
  - Query：可选 `limit=1..100`、`cursor`。
  - 返回 `{ storeRevision, itemId, versions, nextCursor }`，按 revision
    从新到旧排列。

`kind` 为 `fact | decision | lesson | open_loop`。`status` 为
`active | proposed | conflicted | superseded | deleted`。Memory item 的主要字段：

```json
{
  "id": "mem_...",
  "workspaceJid": "web:...",
  "kind": "decision",
  "title": "采用 SQLite",
  "content": "Workspace Memory 以 SQLite 为唯一真相源。",
  "canonicalKey": "memory-store",
  "searchKeys": ["memory-store", "sqlite"],
  "pinned": false,
  "status": "active",
  "importance": 0.9,
  "confidence": 1,
  "validFrom": null,
  "validUntil": null,
  "expiresAt": null,
  "revision": 2,
  "createdAt": "2026-07-28T08:00:00.000Z",
  "updatedAt": "2026-07-28T09:00:00.000Z",
  "deletedAt": null,
  "provenance": {
    "sourceType": "web_user",
    "sourceId": null,
    "sessionId": "session-id",
    "observedAt": "2026-07-28T08:30:00.000Z"
  }
}
```

Version 还包含 `changeType: create | update | forget`、`searchKeys`、`pinned` 和
`actor: { type, id }`，用于展示修订来源；历史版本不可通过 API 原地修改。

### 待确认候选

自动提炼与 Agent `propose` 写入的 Memory 是 `status = 'proposed'` 的候选，不会出现
在 snapshot、搜索或活跃列表中，必须先确认。

- `GET /api/memory/workspaces/:workspaceJid/candidates`
  - Query：可选 `limit=1..100`，默认 50。
  - 返回 `{ storeRevision, candidates: [{ item, candidate }] }`，按创建时间从新到旧。
- `POST /api/memory/workspaces/:workspaceJid/items/:itemId/confirm`
- `POST /api/memory/workspaces/:workspaceJid/items/:itemId/reject`

`candidate` 描述候选本身，不属于 item：

```json
{
  "itemId": "mem_...",
  "sessionKey": "web:...",
  "sessionId": "session-id",
  "runId": "mer_...",
  "appliesWhen": "部署到生产前",
  "searchKeys": ["发布", "回滚"],
  "evidenceMessageIds": ["msg-1", "msg-2"],
  "state": "pending",
  "model": null,
  "createdAt": "2026-07-28T08:00:00.000Z",
  "expiresAt": "2026-08-11T08:00:00.000Z",
  "decidedAt": null,
  "decidedBy": null
}
```

确认请求必须携带 `expectedRevision`，可选地同时提交
`kind`、`title`、`content`、`canonicalKey`、`importance`、`confidence`
（“编辑后确认”）以及 `idempotencyKey`：

```json
{
  "expectedRevision": 1,
  "title": "确认后的标题",
  "content": "确认后的内容",
  "idempotencyKey": "confirm-mem_..."
}
```

拒绝请求只接受 `expectedRevision` 和可选的 `idempotencyKey`；服务端以
`reason: "rejected"` 写入 tombstone。两者都返回
`{ storeRevision, item, replayed }`，item 分别为 `active`（确认）和
`deleted`（拒绝）。候选已被他人处理时返回 409 `revision_conflict`，状态不是
`proposed` 时返回 400 `invalid_request`。候选超过 14 天未确认会自动转为
`superseded`。

### 创建、编辑与忘记

- `POST /api/memory/workspaces/:workspaceJid/items`
- `PATCH /api/memory/workspaces/:workspaceJid/items/:itemId`
- `DELETE /api/memory/workspaces/:workspaceJid/items/:itemId`

创建请求必须包含 `kind` 和非空 `content`，可以包含 `title`、`canonicalKey`、
`searchKeys`、`pinned`、`status`、`importance`、`confidence`、有效期字段、
`provenance` 和 `idempotencyKey`。`searchKeys` 最多 12 项、每项 1–32 字符，省略或
传 `null` 时由宿主按标题和正文派生；`pinned` 只应为核心店铺画像或身份偏好设置。
Web 客户端不能提交 `sourceType` 或 writer 身份；服务端根据认证上下文生成它们。示例：

```json
{
  "kind": "lesson",
  "title": "迁移前先验证备份",
  "content": "恢复演练通过后再切换生产数据。",
  "importance": 0.8,
  "provenance": {
    "sessionId": "session-id",
    "observedAt": "2026-07-28T08:30:00.000Z"
  },
  "idempotencyKey": "client-generated-stable-key"
}
```

PATCH 至少包含一个可修改的 Memory 字段，并必须携带当前
`expectedRevision`。DELETE 表示“忘记”：写入 tombstone/修订历史，而不是删除来源
Session；请求体必须包含 `expectedRevision`，可选 `reason`、`provenance` 和
`idempotencyKey`。

```json
{
  "expectedRevision": 2,
  "reason": "Outdated product decision",
  "provenance": {
    "observedAt": "2026-07-28T10:00:00.000Z"
  }
}
```

POST、PATCH 和 DELETE 均返回
`{ storeRevision, item, replayed }`；GET item 返回相同 wrapper，但不含
`replayed`。`replayed` 表示服务端按相同 idempotency key 返回了已有写入结果。

并发编辑使用 compare-and-set。`expectedRevision` 过期时返回：

```json
{
  "error": "revision_conflict",
  "currentRevision": 3,
  "storeRevision": 9
}
```

客户端必须保留用户草稿并让用户显式加载最新版，不能盲目重试覆盖。相同
idempotency key 被不同请求复用时返回 409 `idempotency_conflict`。校验失败返回
400；无权访问和不存在统一返回 404，避免泄露 Workspace 是否存在。

旧的 `/api/memory/sources`、`/api/memory/search`、`/api/memory/file` 和
`/api/memory/global` 已退役并返回 410。旧文件只保留用于显式离线导出/迁移，
Web 和 Runtime 不再把它们当作第二个可写真相源。

完整产品边界与交互约定见
[Workspace Memory v2](workspace-memory-v2.md)。

## 用量与计费

用量：

- `GET /api/usage/stats`
- `GET /api/usage/models`
- `GET /api/usage/filters`
- `GET /api/usage/records`
- `GET /api/usage/export.csv`
- `GET /api/usage/users`

计费用户侧：

- `GET /api/billing/status`
- `GET /api/billing/plans`
- `GET /api/billing/my/subscription`
- `GET /api/billing/my/balance`
- `GET /api/billing/my/usage`
- `GET /api/billing/my/usage/daily`
- `GET /api/billing/my/transactions`
- `GET /api/billing/my/quota`
- `GET /api/billing/my/access`
- `POST /api/billing/my/redeem`
- `PATCH /api/billing/my/auto-renew`
- `POST /api/billing/my/cancel-subscription`

计费管理接口位于 `/api/billing/admin/*`，统一要求 `manage_billing`。

## 管理、监控与问题报告

管理：

- `GET|POST /api/admin/users`
- `PATCH|DELETE /api/admin/users/:id`
- `POST /api/admin/users/:id/restore`
- `DELETE /api/admin/users/:id/sessions`
- `GET /api/admin/permission-templates`
- `GET|POST /api/admin/invites`
- `DELETE /api/admin/invites/:code`
- `GET /api/admin/audit-log`
- `GET /api/admin/audit-log/export`

监控：

- `GET /api/health`，Public
- `GET /api/status`
- `GET /api/status/memory-consolidation`
- `POST /api/status/groups/:folder/switch-provider`
- `GET /api/status/channel-outbox/uncertain`
- `POST /api/status/channel-outbox/:id/resolve`
- `POST /api/docker/pull`

Agent 镜像只由 `main` 分支的 GitHub Actions 构建并发布。该接口仅在运行主机上执行
`docker pull` 更新已发布镜像，不在用户机器上编译镜像。

投递结果不确定的 outbox 记录会围栏住整个 Turn。飞书文本消息是唯一的例外：发送时
带有由 outbox 幂等 key 派生的 `uuid`，飞书会丢弃 1 小时内相同 `uuid` 的重复请求，
所以恢复循环会在记录创建后 50 分钟内，对发送端点固定的路由（话题回复、已知群聊）
用同一 `uuid` 自动重发，成功后标记为 `delivered`；重发失败的记录保持不确定状态。
其余记录（图片、文件、私聊、超出窗口、启用去重之前发出的消息）仍需人工确认后放行。`resolve` 使用 `expectedRevision` 做 compare-and-set，取值为
`delivered`（需要 `providerMessageId`）或 `failed`；revision 过期返回 409，
调用方必须重新读取后再决定，不能盲目重试。列表不返回 payload。

`GET /api/status/memory-consolidation` 需要 `manage_system_config`，返回夜间整理
的当前配置（`enabled`、`time`、`batchSize`、`maxRuntimeMs`）和每个 Workspace
最近一次运行的结果，字段包括 `lastRunAt`、`lastStatus`、`processed`、`merged`、
`demoted`、`skippedGroups`、`lastError`、`durationMs` 以及仍在生效的
`leaseOwner`/`leaseExpiresAt`。响应只有计数器，不含任何 Memory 内容。

问题报告：

- `GET /api/bug-report/capabilities`
- `POST /api/bug-report/generate`
- `POST /api/bug-report/submit`

目录浏览：

- `GET|POST /api/browse/directories`

## WebSocket

`/ws` 在 Upgrade 时校验 Cookie Session 和 Origin。

客户端主要操作：

- `send_message`
- `terminal_start`
- `terminal_input`
- `terminal_resize`
- `terminal_stop`

服务端主要事件：

- `new_message`
- `agent_reply`
- `typing`
- `status_update`
- `stream_event`
- `agent_status`
- `terminal_output`
- `terminal_started`
- `terminal_stopped`
- `terminal_error`
- `docker_pull_log`
- `docker_pull_complete`

精确联合类型和字段以 `src/web.ts`、`src/types.ts` 与 `shared/stream-event.ts` 为准。
