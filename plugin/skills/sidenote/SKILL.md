---
name: sidenote
description: Open the SideNote notepad panel and work with the user's local notes. Use when the user asks for their notes, wants to capture an idea, or asks about their tasks and checklists. Notes are private and stored locally.
---

# SideNote

SideNote is a local-first notepad that lives beside the conversation. Notes are stored under the Codex home directory (`~/.codex/sidenote`) and are only readable through this plugin's tools when the user has enabled AI access in SideNote settings.

## Opening the panel

Call `sidenote_open` when the user wants to write, browse or organize notes. The tool returns a UI resource that Codex renders as an interactive panel. In hosts that cannot render MCP-App UI, tell the user to run the panel from the SideNote plugin instead of pretending it opened.

## Reading and writing notes

- `sidenote_list_notes` lists notes (title, category, project, updated time, preview).
- `sidenote_read_note` returns one note's title and Markdown body.
- `sidenote_create_note` creates a note in an existing category.
- `sidenote_update_note` updates title/body/category or moves a note to trash. Bodies use the shared Markdown subset (headings, lists, task lists, quotes, code fences, links).

Task tools:

- `sidenote_list_tasks` lists checklist items collected from notes, with `all`, `open`, `done`, `today` and `overdue` filters.
- `sidenote_update_task` checks a task, sets its due date or priority, or renames it.

Every one of these tools fails with a clear error when the user has not enabled AI access. Do not attempt to bypass that setting. When the user asks you to summarize or plan, prefer reading only the notes they name rather than the whole database.

## Privacy

Never send note contents to another service, and never write notes into the conversation unless the user asks. SideNote works fully offline without any AI tool calls.
