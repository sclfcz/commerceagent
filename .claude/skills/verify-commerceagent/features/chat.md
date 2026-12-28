# Workbench chat

The workbench (`/chat`) lists workspaces and sessions, lets users create workspaces and sessions,
and sends messages to the workspace's agent.

## Sub-features

- `chat-main` opens the main session `CommerceAgent 对话` of the home workspace.
- `chat-new-workspace` creates a workspace via `button "新建工作区"`.
- `chat-new-session` creates a runtime session via `button "新建会话"`.
- `chat-send` sends a message and streams the agent reply.
- `chat-channel-hint` shows the "未配置消息渠道" banner with `去配置` / `关闭`.

## How to get to it (user POV)

- Sidebar `运营工作台` (`/chat`, `/chat/<groupFolder>`). It is a `button` on `/chat` itself and a `link` elsewhere, so match it with `getByRole('navigation').getByText('运营工作台')`.

## Driving it with drive.mjs

Preconditions:

- Default baseline: `region "主智能体 · CommerceAgent"`, one direct session, Host execution mode (`直接对话 · 宿主机`).

- **Main session.** `/chat` shows `heading "开始主会话"` and starter buttons such as `分析代码 …`.
- **Workspace settings.** `button "工作区设置"` and `button "管理工作区群聊绑定"` open their panels.
- **New session.** Click `button "新建会话"`; a second session row appears in the complementary list.
- **Send.** Typing a message and sending it reaches the runner; on the scaffold provider the run fails at the closed port. Prove only the user turn persisted (the message list and the `/api/groups/:jid/messages` family), never an agent reply.

## Gotchas

- No journey file yet.
- Agent replies need a real provider (`npm run test:real-model`, costs money; never log credentials, endpoints, model names or raw replies).
- Host workspaces run the runner as a host process on this machine; avoid prompts that touch files outside the disposable data dir.
