# Workspace Memory

Users browse, create and search distilled cross-session knowledge for a workspace (facts,
decisions, lessons, follow-ups), separate from chat history.

## Sub-features

- `memory-browse` shows the four category counters and the list for the selected workspace.
- `memory-create` creates a memory via `dialog "新建工作区记忆"`.
- `memory-search` filters with `textbox "搜索当前工作区的记忆"`.
- `memory-workspace` switches with `combobox "工作区"`.

## How to get to it (user POV)

- Sidebar `记忆` (`/memory`). The URL gains `?workspace=<jid>` (baseline: `web:main`).

## Driving it with drive.mjs

Preconditions:

- Default baseline: workspace `verifyadmin Home`, `Store revision 0`, zero memories. Memory is
  stored in the instance's PGlite under `DATA_DIR/memory-pg/`, not SQLite.

- **Browse.** `/memory` shows `heading "Workspace Memory"` and buttons `0 事实 …`, `0 决策 …`, `0 经验 …`, `0 待跟进 …`.
- **Create.** Click `button "新建记忆"`. In `dialog "新建工作区记忆"`, keep `combobox "类别"` (`事实`), fill `textbox "内容"` (and optionally `textbox "标题（可选）"`, `textbox "检索关键词（可选）"`). `button "创建"` enables once content is filled. Click it. Proof: the `事实` counter reads `1`, the list shows the title, and the store revision increments. Read it back through the `/api/memory` route family in `docs/API.md`.
- **Search.** Type a keyword into `textbox "搜索当前工作区的记忆"`; only matching items remain.

## Gotchas

- No journey file yet; this recipe's handles come from an ARIA probe, and the create proof has not been executed.
- Automatic extraction (`MEMORY_EXTRACTION_ENABLED`) needs model replies and cannot be verified on the scaffold provider.
- Nightly consolidation runs at `MEMORY_CONSOLIDATION_TIME`; do not wait for it in a journey.
