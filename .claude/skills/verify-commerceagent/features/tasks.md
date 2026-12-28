# Scheduled tasks

Users create cron, interval or one-shot tasks that run in a workspace, then pause, resume, trash
or restore them from the task center.

## Sub-features

- `tasks-list` shows counters (`当前 · 已启用 · 已暂停 · 执行中 · 回收站`) and `tablist "任务视图"`.
- `tasks-create-manual` creates a task through `手动配置`.
- `tasks-create-ai` parses natural language through `AI 智能创建` (needs a model).
- `tasks-search` filters with `textbox "搜索定时任务"`.
- `tasks-trash` moves to and restores from `tab "回收站 N"`.

## How to get to it (user POV)

- Sidebar `任务中心` (`/tasks`), then `button "创建任务"` (header or empty state).

## Driving it with drive.mjs

Preconditions:

- Default baseline, zero tasks. The create panel `heading "创建定时任务"` opens inline, not as a dialog.

- **Open create.** Click `getByRole('button', { name: '创建任务' }).first()`. The panel shows `AI 智能创建` / `手动配置`, an unnamed workspace `combobox` (`默认工作区`), a context-mode `combobox` (`独立任务会话（默认）`), and `checkbox "Web（始终）"` checked and disabled.
- **Manual create.** Click `button "手动配置"`, fill the schedule and prompt, and submit with the panel's `创建任务` button (disabled until valid). Proof: the `当前任务` tab count increments, and `GET /api/tasks` lists the task with its `next_run`.
- **Trash.** Delete from the row menu. Proof: `回收站` count increments and the task leaves `当前任务`.

## Gotchas

- No journey file yet; the manual form fields after `手动配置` have not been probed.
- `AI 智能创建` and any task _execution_ need a model reply and cannot be proven on the scaffold provider; a run will fail against `127.0.0.1:9`.
- The workspace and context comboboxes have no accessible name; scope them by the preceding text (`所属工作区`, `上下文模式`).
- Two `创建任务` buttons exist in the empty state, plus the disabled submit one.
