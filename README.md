# SideNote for OpenAI Codex

A quiet little notepad for Codex. SideNote ships as a Codex plugin: a local MCP
server owns your notes, and a compact MCP App panel gives you the full editor
inside Codex. Everything is local — no account, no sync service, no model calls
unless you explicitly turn AI access on.

[![CI](https://github.com/isnxnet/codex-sidenote/actions/workflows/ci.yml/badge.svg)](https://github.com/isnxnet/codex-sidenote/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## Features

- **Rich text without the weight** — headings, lists, nested checklists, quotes,
  code, links, dividers, highlights, Markdown shortcuts, slash commands,
  undo/redo and drag-to-reorder blocks.
- **Notes that stay organized** — categories, colored tags, pinned and recent
  notes, search, duplicate/rename/trash, project-scoped notes and a trash view.
- **Checklists that become tasks** — the Tasks view gathers every checkbox from
  your notes, with today/overdue filters, priorities, due dates and progress.
- **Local-first storage** — versioned JSON in `~/.codex/sidenote`, atomic writes,
  backup rotation, corruption recovery, and JSON/Markdown import/export.
- **English and 简体中文** — switch in SideNote settings (defaults to your locale).
- **AI off by default** — the agent can only touch notes after you enable it.

## Install

Requirements: Codex desktop app 26.x (MCP Apps support) or the Codex CLI, and
Node.js 18+ on your `PATH`.

1. Clone this repository anywhere, e.g. `git clone https://github.com/isnxnet/codex-sidenote`.
2. Register the bundled marketplace and install the plugin:

   ```bash
   codex plugin marketplace add /path/to/codex-sidenote
   codex plugin add sidenote@sidenote
   ```

3. Restart the Codex app. The plugin appears under **Plugins → SideNote**.
4. Open the panel by asking Codex to *"open SideNote"* (the `sidenote_open`
   tool), or call it directly from the plugin's tool list.

To uninstall: `codex plugin remove sidenote@sidenote`. Your notes stay in
`~/.codex/sidenote` until you delete that folder.

## Using SideNote

- **New note** from the header. **Search** with `Ctrl/⌘ + F`, **save now** with
  `Ctrl/⌘ + S` (saving is automatic anyway).
- **Quick note** at the top of the note list saves as you type.
- Type `#`, `-`, `1.`, `[]`, `>`, ` ``` ` or `---` at the start of a line for
  Markdown shortcuts, or `/` on an empty line for the slash menu.
- In a checklist, `Enter` continues the list, `Tab`/`Shift+Tab` nests, and
  `Enter` on an empty item exits the list.
- Drag the handle beside a block to reorder it.
- The header shows a saving/saved state and the current task progress.
- Categories can be renamed, recolored, reordered and deleted. Six defaults ship
  (Quick Notes, To-do, Projects, Ideas, Bugs, Personal).
- Drag a note onto a category to file it; **Move to project** scopes a note to a
  project name.

## AI access

Note-taking works with zero model calls and zero network traffic.

- **AI access is disabled by default.** In SideNote settings, *AI access* must be
  turned on before the agent tools (`sidenote_list_notes`, `sidenote_read_note`,
  `sidenote_create_note`, `sidenote_update_note`, `sidenote_list_tasks`,
  `sidenote_update_task`) will return anything but an error.
- While it is off, the panel's **Copy as prompt** action is the safe way to hand
  text to Codex manually; nothing is injected into the conversation.
- Notes are never sent to a model automatically.

## Storage and privacy

- Notes live in `~/.codex/sidenote/notes.json` (versioned database) with
  `notes.backup.json` kept from the previous save. Writes go through a temp file
  plus rename, so a crash cannot leave a half-written database.
- Set `SIDENOTE_HOME` to use a different folder (tests and advanced setups).
- Export JSON for a full backup (notes, trash, categories, tags, settings) or
  Markdown for reading. Import accepts JSON, Markdown or plain text and merges.
- `.gitignore` excludes local notes, backups, exports, databases and
  `node_modules`. If a bad payload is ever found, the server quarantines it as
  `notes.corrupt-<time>.json` and restores the backup.

Data format is versioned (`version: 1`) and shared with the DeepSeek Harness
edition, so exports are interchangeable.

## Development

```bash
npm install
npm run typecheck
npm test              # shared jsdom suite
npm run build         # plugin/mcp/server.mjs + plugin/ui/panel.html
node tests/smoke.mjs  # end-to-end MCP protocol check (14 assertions)
```

`src/shared` is the canonical shared source for both SideNote editions. Change it
in `dsh-sidenote` and run `node scripts/sync-shared.mjs` here (or use `--check` in
CI). The script only touches `src/shared` and `assets/icon.svg`.

### Layout

```
src/shared/            framework-free notepad (editor, model, storage, UI, i18n)
src/integration/codex/ MCP server, webview bridge, panel bootstrap
plugin/                built plugin: manifest, .mcp.json, MCP server, panel HTML
scripts/               build + shared-source sync
tests/                 jsdom tests + MCP smoke test
```

## Host API notes

- **Panel surface.** Codex desktop supports MCP Apps: `sidenote_open` returns a
  `ui://` resource rendered in a Codex panel, with display-mode requests and the
  `window.openai` bridge used for theme, locale and host actions.
- **No native sidebar row.** Unlike a first-party panel, a Codex plugin cannot
  register its own persistent rail entry; the panel is opened from the plugin's
  tools/conversation. This is a host limitation, not a stub: the full notepad,
  autosave and AI gating all work inside the panel.
- **Storage lives in the server**, not the webview, so notes survive app restart
  and panel reloads, and the agent tools read the same database. The webview uses
  the server through `sidenote_ui_load`/`sidenote_ui_save`, with a per-panel
  token; a webview-only deployment can fall back to local storage.

## License

MIT © Kevin Wu
