#!/usr/bin/env node

// src/integration/codex/server.ts
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

// src/shared/util.ts
function uid(prefix = "") {
  const c = globalThis.crypto;
  const raw = c && typeof c.randomUUID === "function" ? c.randomUUID().replace(/-/g, "") : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}${raw.slice(0, 16)}`;
}
function now() {
  return Date.now();
}

// src/shared/model.ts
var DATA_VERSION = 1;
var BUILTIN_CATEGORIES = [
  { id: "quick-notes", key: "category.quick", color: "amber" },
  { id: "todo", key: "category.todo", color: "sage" },
  { id: "projects", key: "category.projects", color: "sky" },
  { id: "ideas", key: "category.ideas", color: "lilac" },
  { id: "bugs", key: "category.bugs", color: "coral" },
  { id: "personal", key: "category.personal", color: "slate" }
];
function createDefaultDatabase(language = "en") {
  return {
    version: DATA_VERSION,
    notes: [],
    categories: BUILTIN_CATEGORIES.map((entry, index) => ({
      id: entry.id,
      name: entry.key,
      color: entry.color,
      order: index,
      builtin: true
    })),
    tags: [],
    settings: {
      language,
      showCompleted: true,
      defaultCategoryId: "quick-notes",
      lastNoteId: null,
      aiAccess: false
    }
  };
}
function createNote(partial = {}) {
  const stamp = now();
  return {
    id: uid("n_"),
    title: "",
    body: "",
    categoryId: "quick-notes",
    tagIds: [],
    pinned: false,
    project: null,
    order: -stamp,
    createdAt: stamp,
    updatedAt: stamp,
    deletedAt: null,
    rev: 1,
    ...partial
  };
}
function notePreview(body, max = 120) {
  const text = body.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<\/(p|div|li|h[1-6]|blockquote|pre)>/gi, " ").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/#{1,6}\s/g, "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}\u2026` : text;
}

// src/shared/html.ts
var ALLOWED = /* @__PURE__ */ new Set([
  "p",
  "div",
  "br",
  "h1",
  "h2",
  "h3",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
  "del",
  "mark",
  "span",
  "a",
  "hr"
]);
var SAFE_HREF = /^(https?:|mailto:|tel:)/i;
var VOID_TAGS = /* @__PURE__ */ new Set(["br", "hr", "img"]);
function preferredDocument() {
  return typeof document !== "undefined" ? document : null;
}
function cleanNode(node, doc, out) {
  if (node.nodeType === 3) {
    out.push(doc.createTextNode(node.nodeValue ?? ""));
    return;
  }
  if (node.nodeType !== 1) return;
  const el = node;
  const tag = el.tagName.toLowerCase();
  if (tag === "script" || tag === "style" || tag === "iframe" || tag === "object" || tag === "embed") {
    return;
  }
  if (!ALLOWED.has(tag)) {
    for (const child of Array.from(el.childNodes)) cleanNode(child, doc, out);
    return;
  }
  const target = doc.createElement(tag);
  if (tag === "a") {
    const href = (el.getAttribute("href") ?? "").trim();
    if (href && SAFE_HREF.test(href)) {
      target.setAttribute("href", href);
      target.setAttribute("target", "_blank");
      target.setAttribute("rel", "noopener noreferrer");
    } else {
      for (const child of Array.from(el.childNodes)) cleanNode(child, doc, out);
      return;
    }
  }
  if (tag === "li") {
    const checked = el.getAttribute("data-checked");
    if (checked === "true" || checked === "false") {
      target.setAttribute("data-checked", checked);
      target.setAttribute("data-task-id", el.getAttribute("data-task-id") ?? "");
      const due = el.getAttribute("data-due");
      if (due && /^\d{4}-\d{2}-\d{2}$/.test(due)) target.setAttribute("data-due", due);
      const priority = el.getAttribute("data-priority");
      if (priority === "low" || priority === "medium" || priority === "high") {
        target.setAttribute("data-priority", priority);
      }
    }
  }
  if (tag === "span" && el.getAttribute("data-hl")) {
    target.setAttribute("data-hl", el.getAttribute("data-hl") ?? "");
  }
  const inner = [];
  for (const child of Array.from(el.childNodes)) cleanNode(child, doc, inner);
  if (inner.length === 0 && !VOID_TAGS.has(tag)) return;
  target.append(...inner);
  out.push(target);
}
function sanitizeHtml(html) {
  if (!html) return "";
  const doc = preferredDocument();
  if (!doc) return html;
  const source = doc.createElement("div");
  source.innerHTML = html;
  const target = doc.createElement("div");
  const nodes = [];
  for (const child of Array.from(source.childNodes)) cleanNode(child, doc, nodes);
  target.append(...nodes);
  return target.innerHTML;
}
function parseInline(text) {
  let out = text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>");
  out = out.replace(/~~([^~]+)~~/g, "<s>$1</s>");
  out = out.replace(/==([^=]+)==/g, "<mark>$1</mark>");
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return out;
}
function splitMarkdown(md) {
  return md.replace(/\r\n/g, "\n").split("\n").map((raw) => {
    const text = raw.replace(/\t/g, "  ");
    const indent = Math.min(5, Math.floor((text.match(/^ */)?.[0].length ?? 0) / 2));
    let rest = text.trim();
    let list = null;
    let checked = null;
    const task = /^[-*+]\s+\[( |x|X)\]\s+(.*)$/.exec(rest);
    if (task) {
      list = "ul";
      checked = task[1] !== " ";
      rest = task[2] ?? "";
    } else if (/^[-*+]\s+/.test(rest)) {
      list = "ul";
      rest = rest.replace(/^[-*+]\s+/, "");
    } else if (/^\d+[.)]\s+/.test(rest)) {
      list = "ol";
      rest = rest.replace(/^\d+[.)]\s+/, "");
    }
    return { text: rest, indent, list, checked };
  });
}
function markdownToHtml(md) {
  const lines = splitMarkdown(md);
  const out = [];
  let listOpen = null;
  let inCode = false;
  let code = [];
  let paragraph = [];
  const closeList = () => {
    if (listOpen) {
      out.push(`</${listOpen}>`);
      listOpen = null;
    }
  };
  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(parseInline).join("<br>")}</p>`);
      paragraph = [];
    }
  };
  const stack = [];
  const closeTo = (depth) => {
    while (stack.length > depth) {
      const last = stack.pop();
      if (last) out.push(`</${last.list}></li>`);
    }
  };
  for (const line of lines) {
    if (/^```/.test(line.text)) {
      if (inCode) {
        out.push(`<pre><code>${code.join("\n").replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`);
        code = [];
        inCode = false;
      } else {
        flushParagraph();
        closeList();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      code.push(line.text);
      continue;
    }
    if (!line.text) {
      flushParagraph();
      closeList();
      while (stack.length) {
        const last = stack.pop();
        if (last) out.push(`</${last.list}></li>`);
      }
      continue;
    }
    if (line.list) {
      flushParagraph();
      while (stack.length && stack[stack.length - 1].indent > line.indent) {
        const last = stack.pop();
        if (last) out.push(`</${last.list}></li>`);
      }
      const top = stack[stack.length - 1];
      if (!top) {
        out.push(`<${line.list}>`);
        stack.push({ list: line.list, indent: line.indent });
        listOpen = line.list;
      } else if (line.indent > top.indent) {
        out.push(`<${line.list}>`);
        stack.push({ list: line.list, indent: line.indent });
        listOpen = line.list;
      } else if (top.list !== line.list) {
        out.push(`</${top.list}><${line.list}>`);
        top.list = line.list;
        listOpen = line.list;
      } else {
        out.push("</li>");
      }
      const taskAttr = line.checked !== null ? ` data-checked="${line.checked}" data-task-id=""` : "";
      out.push(`<li${taskAttr}>${parseInline(line.text)}`);
      continue;
    }
    closeTo(0);
    closeList();
    const heading = /^(#{1,3})\s+(.*)$/.exec(line.text);
    if (heading) {
      flushParagraph();
      out.push(`<h${heading[1].length}>${parseInline(heading[2])}</h${heading[1].length}>`);
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.text)) {
      flushParagraph();
      out.push("<hr>");
      continue;
    }
    if (/^>\s?/.test(line.text)) {
      flushParagraph();
      out.push(`<blockquote><p>${parseInline(line.text.replace(/^>\s?/, ""))}</p></blockquote>`);
      continue;
    }
    paragraph.push(line.text);
  }
  flushParagraph();
  closeTo(0);
  closeList();
  if (inCode) {
    out.push(`<pre><code>${code.join("\n").replace(/&/g, "&amp;").replace(/</g, "&lt;")}</code></pre>`);
  }
  return sanitizeHtml(out.join(""));
}

// src/integration/codex/server.ts
var SERVER_VERSION = "0.1.0";
var PROTOCOL_VERSION = "2025-06-18";
var UI_URI = "ui://sidenote/panel.html";
var HOME = process.env.SIDENOTE_HOME || path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "sidenote");
var TOKEN = crypto.randomBytes(18).toString("hex");
var Store = class {
  dir = HOME;
  db = null;
  revision = 0;
  loaded = false;
  file(name) {
    return path.join(this.dir, name);
  }
  async init() {
    if (this.loaded) return;
    this.loaded = true;
    await fs.mkdir(this.dir, { recursive: true });
    const primary = await readJson(this.file("notes.json"));
    let db = normalize(primary?.data);
    if (!db && primary?.raw) await this.quarantine(primary.raw, "primary");
    if (!db) {
      for (const name of ["notes.backup.json", "notes.backup2.json"]) {
        const backup = await readJson(this.file(name));
        db = normalize(backup?.data);
        if (db) break;
      }
    }
    const state = await readJson(this.file("state.json"));
    this.revision = typeof state?.data === "object" && state?.data && typeof state.data.revision === "number" ? state.data.revision : 0;
    this.db = db ?? createDefaultDatabase("en");
    if (!db) await this.persist(this.db);
  }
  async get() {
    await this.init();
    return this.db;
  }
  async update(mutator) {
    const db = await this.get();
    mutator(db);
    this.revision += 1;
    await this.persist(db);
    return db;
  }
  async replace(db) {
    await this.init();
    this.db = db;
    this.revision += 1;
    await this.persist(db);
    return db;
  }
  getRevision() {
    return this.revision;
  }
  async persist(db) {
    const payload = JSON.stringify({ ...db, version: DATA_VERSION }, null, 2);
    await atomicWrite(this.file("notes.json"), payload);
    await atomicWrite(this.file("notes.backup.json"), payload);
    await atomicWrite(this.file("state.json"), JSON.stringify({ revision: this.revision }));
  }
  async quarantine(raw, reason) {
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    try {
      await fs.writeFile(this.file(`corrupt-${reason}-${stamp}.json`), raw);
      await fs.rename(this.file("notes.json"), this.file(`notes.invalid-${stamp}.json`));
    } catch {
    }
  }
};
async function readJson(file) {
  try {
    const raw = await fs.readFile(file, "utf8");
    try {
      return { raw, data: JSON.parse(raw) };
    } catch {
      return { raw, data: null };
    }
  } catch {
    return null;
  }
}
async function atomicWrite(file, payload) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, payload, "utf8");
  await fs.rename(tmp, file);
}
var store = new Store();
var object = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false
});
var tools = [
  {
    name: "sidenote_ui_load",
    title: "Load SideNote data",
    description: "Internal: load the notepad database for the SideNote panel.",
    inputSchema: object({ token: { type: "string" } }, ["token"]),
    visibility: ["app"]
  },
  {
    name: "sidenote_ui_save",
    title: "Save SideNote data",
    description: "Internal: persist the notepad database from the SideNote panel.",
    inputSchema: object(
      { token: { type: "string" }, database: { type: "object" } },
      ["token", "database"]
    ),
    visibility: ["app"]
  },
  {
    name: "sidenote_open",
    title: "Open SideNote",
    description: "Open the SideNote notepad panel: notes, categories, and task checklists.",
    inputSchema: object({}),
    visibility: ["model", "app"]
  },
  {
    name: "sidenote_list_notes",
    title: "List SideNote notes",
    description: "List notes (id, title, category, tags, project, preview). Requires the user to enable AI access in SideNote settings.",
    inputSchema: object({
      query: { type: "string" },
      category: { type: "string" },
      project: { type: "string" },
      includeTrash: { type: "boolean" }
    }),
    visibility: ["model"],
    gated: true
  },
  {
    name: "sidenote_read_note",
    title: "Read a SideNote note",
    description: "Read one note by id, including its full rich-text body. Requires AI access.",
    inputSchema: object({ id: { type: "string" } }, ["id"]),
    visibility: ["model"],
    gated: true
  },
  {
    name: "sidenote_create_note",
    title: "Create a SideNote note",
    description: "Create a note. `body` accepts Markdown. Requires AI access.",
    inputSchema: object({
      title: { type: "string" },
      body: { type: "string" },
      category: { type: "string" },
      project: { type: "string" }
    }),
    visibility: ["model"],
    gated: true
  },
  {
    name: "sidenote_update_note",
    title: "Update a SideNote note",
    description: "Update a note title/body/category/project/pin. `body` replaces the whole body and accepts Markdown. Requires AI access.",
    inputSchema: object({
      id: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      category: { type: "string" },
      project: { type: "string" },
      pinned: { type: "boolean" }
    }, ["id"]),
    visibility: ["model"],
    gated: true
  },
  {
    name: "sidenote_list_tasks",
    title: "List SideNote tasks",
    description: "List checklist items across notes (open/done/today/overdue). Requires AI access.",
    inputSchema: object({ filter: { type: "string", enum: ["all", "open", "done", "today", "overdue"] } }),
    visibility: ["model"],
    gated: true
  },
  {
    name: "sidenote_update_task",
    title: "Update a SideNote task",
    description: "Change a checklist item text, completion, due date (YYYY-MM-DD) or priority (low/medium/high). Requires AI access.",
    inputSchema: object({
      noteId: { type: "string" },
      taskId: { type: "string" },
      text: { type: "string" },
      checked: { type: "boolean" },
      due: { type: ["string", "null"] },
      priority: { type: ["string", "null"], enum: ["low", "medium", "high", null] }
    }, ["noteId", "taskId"]),
    visibility: ["model"],
    gated: true
  }
];
function toolResult(payload, extra = {}) {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
    ...extra
  };
}
function errorResult(message) {
  return { content: [{ type: "text", text: message }], isError: true };
}
function assertToken(args) {
  if (typeof args.token !== "string" || args.token !== TOKEN) throw new Error("SideNote: invalid panel token");
}
async function requireAi() {
  const db = await store.get();
  if (!db.settings.aiAccess) return null;
  return db;
}
function aiDisabled() {
  return errorResult(
    "SideNote AI access is off. Ask the user to open SideNote \u2192 Settings \u2192 \u201CAllow the AI agent to read and write notes\u201D, then retry."
  );
}
function plainPreview(note) {
  return note.body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
}
function plainText(html) {
  return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
}
function normalize(raw) {
  if (!raw || typeof raw !== "object") return null;
  const input = raw;
  if (!Array.isArray(input.notes) || !Array.isArray(input.categories)) return null;
  const base = createDefaultDatabase("en");
  const categories = input.categories.filter(
    (entry) => entry && typeof entry.id === "string" && typeof entry.name === "string"
  );
  if (!categories.length) categories.push(...base.categories);
  const notes = input.notes.filter((entry) => entry && typeof entry.id === "string").map((entry) => ({
    ...entry,
    title: typeof entry.title === "string" ? entry.title : "",
    body: typeof entry.body === "string" ? entry.body : "",
    categoryId: typeof entry.categoryId === "string" ? entry.categoryId : categories[0].id,
    tagIds: Array.isArray(entry.tagIds) ? entry.tagIds.filter((id) => typeof id === "string") : [],
    pinned: entry.pinned === true,
    project: typeof entry.project === "string" ? entry.project : null,
    order: typeof entry.order === "number" ? entry.order : 0,
    createdAt: typeof entry.createdAt === "number" ? entry.createdAt : Date.now(),
    updatedAt: typeof entry.updatedAt === "number" ? entry.updatedAt : Date.now(),
    deletedAt: typeof entry.deletedAt === "number" ? entry.deletedAt : null,
    rev: typeof entry.rev === "number" ? entry.rev : 0
  }));
  return {
    version: DATA_VERSION,
    notes,
    categories,
    tags: Array.isArray(input.tags) ? input.tags.filter((tag) => tag && typeof tag.id === "string") : [],
    settings: { ...base.settings, ...input.settings && typeof input.settings === "object" ? input.settings : {} }
  };
}
function attr(attrs, name) {
  const match = new RegExp(`${name}="([^"]*)"`).exec(attrs);
  return match ? match[1] : null;
}
function listTasks(db, filter) {
  const today = /* @__PURE__ */ new Date();
  const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  const tasks = [];
  for (const note of db.notes) {
    if (note.deletedAt) continue;
    const pattern = /<li\b([^>]*)>([\s\S]*?)<\/li>/g;
    let match;
    while (match = pattern.exec(note.body)) {
      const attrs = match[1] ?? "";
      const id = attr(attrs, "data-task-id");
      if (!id) continue;
      const dueRaw = attr(attrs, "data-due");
      const priorityRaw = attr(attrs, "data-priority");
      const checked = attr(attrs, "data-checked") === "true";
      const depth = Number(attr(attrs, "data-depth") ?? "0");
      tasks.push({
        id,
        noteId: note.id,
        noteTitle: note.title || notePreview(note.body, 60) || "",
        text: plainText(match[2] ?? ""),
        checked,
        dueRaw: dueRaw || null,
        priority: priorityRaw === "low" || priorityRaw === "medium" || priorityRaw === "high" ? priorityRaw : null,
        depth: Number.isFinite(depth) ? depth : 0
      });
    }
  }
  return tasks.filter((task) => {
    if (filter === "open") return !task.checked;
    if (filter === "done") return task.checked;
    if (filter === "today") return !task.checked && task.dueRaw === iso;
    if (filter === "overdue") return !task.checked && Boolean(task.dueRaw) && task.dueRaw < iso;
    return true;
  });
}
function assignTaskIds(html) {
  return html.replace(/<li([^>]*data-checked="(?:true|false)"[^>]*data-task-id=")"/g, (_match, prefix) => `<li${prefix}${uid("t_")}"`);
}
function escapeHtml(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
function updateTaskHtml(body, taskId, patch) {
  const safe = taskId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`<li\\b([^>]*data-task-id="${safe}"[^>]*)>([\\s\\S]*?)<\\/li>`);
  const match = pattern.exec(body);
  if (!match) return null;
  const attrs = match[1] ?? "";
  const inner = match[2] ?? "";
  const replacement = (name, value, current) => {
    const existing = new RegExp(`${name}="[^"]*"`);
    if (existing.test(current)) return current.replace(existing, `${name}="${value}"`);
    return `${current} ${name}="${value}"`;
  };
  let nextAttrs = attrs;
  if (patch.checked !== void 0) nextAttrs = replacement("data-checked", String(patch.checked), nextAttrs);
  if (patch.due !== void 0) nextAttrs = replacement("data-due", patch.due ?? "", nextAttrs);
  if (patch.priority !== void 0) nextAttrs = replacement("data-priority", patch.priority ?? "", nextAttrs);
  const nextInner = patch.text !== void 0 ? escapeHtml(patch.text) : inner;
  return body.replace(match[0], `<li${nextAttrs}>${nextInner}</li>`);
}
function noteSummary(note, db) {
  const category = db.categories.find((entry) => entry.id === note.categoryId);
  const tags = note.tagIds.map((id) => db.tags.find((tag) => tag.id === id)?.name).filter(Boolean);
  return {
    id: note.id,
    title: note.title,
    category: category?.name ?? note.categoryId,
    tags,
    project: note.project,
    pinned: note.pinned,
    updatedAt: note.updatedAt,
    preview: plainPreview(note),
    trashed: Boolean(note.deletedAt)
  };
}
function categoryId(db, wanted) {
  if (!wanted) return void 0;
  const match = db.categories.find((entry) => entry.id === wanted || entry.name.toLowerCase() === wanted.toLowerCase());
  return match?.id;
}
async function callTool(name, args) {
  if (name === "sidenote_ui_load") {
    assertToken(args);
    const db = await store.get();
    return toolResult({ database: db, revision: store.getRevision(), token: TOKEN });
  }
  if (name === "sidenote_ui_save") {
    assertToken(args);
    const db = normalize(args.database);
    if (!db) return errorResult("SideNote: the panel sent an invalid database payload");
    await store.replace(db);
    return toolResult({ ok: true, revision: store.getRevision(), aiAccess: db.settings.aiAccess });
  }
  if (name === "sidenote_open") {
    return {
      content: [{ type: "text", text: "SideNote is open in the panel." }],
      _meta: { ui: { resourceUri: UI_URI } }
    };
  }
  if (name === "sidenote_list_notes") {
    const db = await requireAi();
    if (!db) return aiDisabled();
    const category = categoryId(db, typeof args.category === "string" ? args.category : void 0);
    const project = typeof args.project === "string" ? args.project : void 0;
    const includeTrash = args.includeTrash === true;
    const query = typeof args.query === "string" ? args.query : "";
    let notes = db.notes.filter((note) => includeTrash ? true : !note.deletedAt);
    if (category) notes = notes.filter((note) => note.categoryId === category);
    if (project) notes = notes.filter((note) => note.project === project);
    if (query) {
      const needle = query.toLowerCase();
      notes = notes.filter((note) => `${note.title} ${plainText(note.body)}`.toLowerCase().includes(needle));
    }
    notes.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    return toolResult({ notes: notes.map((note) => noteSummary(note, db)), revision: store.getRevision() });
  }
  if (name === "sidenote_read_note") {
    const db = await requireAi();
    if (!db) return aiDisabled();
    const note = db.notes.find((entry) => entry.id === args.id);
    if (!note) return errorResult(`SideNote: note ${String(args.id)} not found`);
    return toolResult({ ...noteSummary(note, db), body: note.body, markdownHint: "body is HTML; convert to Markdown for reading" });
  }
  if (name === "sidenote_create_note") {
    const db = await requireAi();
    if (!db) return aiDisabled();
    const category = categoryId(db, typeof args.category === "string" ? args.category : void 0);
    let created = null;
    await store.update((current) => {
      created = createNote({
        title: typeof args.title === "string" ? args.title : "",
        body: typeof args.body === "string" ? assignTaskIds(markdownToHtml(args.body)) : "",
        categoryId: category ?? current.settings.defaultCategoryId,
        project: typeof args.project === "string" ? args.project : null
      });
      current.notes.unshift(created);
    });
    return toolResult(created ? noteSummary(created, db) : { ok: false });
  }
  if (name === "sidenote_update_note") {
    const db = await requireAi();
    if (!db) return aiDisabled();
    const note = db.notes.find((entry) => entry.id === args.id);
    if (!note) return errorResult(`SideNote: note ${String(args.id)} not found`);
    let updated = null;
    await store.update((current) => {
      const target = current.notes.find((entry) => entry.id === args.id);
      if (!target) return;
      if (typeof args.title === "string") target.title = args.title;
      if (typeof args.body === "string") target.body = assignTaskIds(markdownToHtml(args.body));
      if (typeof args.category === "string") target.categoryId = categoryId(current, args.category) ?? target.categoryId;
      if (typeof args.project === "string" || args.project === null) target.project = args.project;
      if (typeof args.pinned === "boolean") target.pinned = args.pinned;
      target.updatedAt = Date.now();
      updated = target;
    });
    if (!updated) return errorResult("SideNote: the note disappeared before it could be updated");
    return toolResult(noteSummary(updated, db));
  }
  if (name === "sidenote_list_tasks") {
    const db = await requireAi();
    if (!db) return aiDisabled();
    const filter = typeof args.filter === "string" ? args.filter : "all";
    const tasks = listTasks(db, filter);
    return toolResult({ tasks });
  }
  if (name === "sidenote_update_task") {
    const db = await requireAi();
    if (!db) return aiDisabled();
    let task = null;
    await store.update((current) => {
      const note = current.notes.find((entry) => entry.id === args.noteId);
      if (!note) return;
      const patch = {};
      if (typeof args.checked === "boolean") patch.checked = args.checked;
      if (typeof args.due === "string" || args.due === null) patch.due = args.due;
      if (args.priority === "low" || args.priority === "medium" || args.priority === "high" || args.priority === null) patch.priority = args.priority;
      if (typeof args.text === "string") patch.text = args.text;
      const result = updateTaskHtml(note.body, String(args.taskId), patch);
      if (!result) return;
      note.body = result;
      note.updatedAt = Date.now();
      task = listTasks(current, "all").find((entry) => entry.id === String(args.taskId) && entry.noteId === note.id) ?? null;
    });
    if (!task) return errorResult("SideNote: task not found");
    return toolResult({ task });
  }
  throw new Error(`Unknown tool: ${name}`);
}
function toolWire(definition, db) {
  const enabled = !definition.gated || db?.settings.aiAccess === true;
  const wire = {
    name: definition.name,
    title: definition.title,
    description: enabled ? definition.description : `${definition.description} (currently disabled: AI access is off)`,
    inputSchema: definition.inputSchema,
    _meta: { ui: { visibility: definition.visibility } }
  };
  if (definition.name === "sidenote_open") {
    wire._meta = { ui: { resourceUri: UI_URI, visibility: definition.visibility } };
  }
  if (definition.gated) wire.annotations = { readOnlyHint: false, openWorldHint: false };
  return wire;
}
async function handle(message) {
  const id = message.id;
  const method = message.method;
  const params = message.params ?? {};
  if (typeof method !== "string") return null;
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const failure = (code, text) => ({ jsonrpc: "2.0", id, error: { code, message: text } });
  if (method === "initialize") {
    return reply({
      protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false }, resources: { subscribe: false, listChanged: false } },
      serverInfo: { name: "sidenote", version: SERVER_VERSION },
      instructions: "SideNote is a local notepad. Notes stay on this machine. Use sidenote_open to show the panel. AI tools are disabled until the user enables AI access in SideNote settings."
    });
  }
  if (method.startsWith("notifications/")) return null;
  if (method === "ping") return reply({});
  if (method === "tools/list") {
    const db = await store.get();
    return reply({ tools: tools.map((definition) => toolWire(definition, db)) });
  }
  if (method === "tools/call") {
    const name = typeof params.name === "string" ? params.name : "";
    const args = params.arguments ?? {};
    try {
      return reply(await callTool(name, args));
    } catch (error) {
      return reply({ content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true });
    }
  }
  if (method === "resources/list") {
    return reply({
      resources: [
        { uri: UI_URI, name: "SideNote", title: "SideNote notepad", mimeType: "text/html;profile=mcp-app" }
      ]
    });
  }
  if (method === "resources/templates/list") return reply({ resourceTemplates: [] });
  if (method === "resources/read") {
    if (params.uri !== UI_URI) return failure(-32602, "Unknown resource");
    const html = (await readWidget()).replaceAll("%%SIDENOTE_TOKEN%%", TOKEN);
    return reply({ contents: [{ uri: UI_URI, mimeType: "text/html;profile=mcp-app", text: html }] });
  }
  if (method === "shutdown") return reply({});
  return failure(-32601, `Method not found: ${method}`);
}
var widgetHtml = null;
async function readWidget() {
  if (widgetHtml) return widgetHtml;
  const candidates = [
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ui", "panel.html"),
    path.join(process.cwd(), "plugin", "ui", "panel.html")
  ];
  for (const file of candidates) {
    try {
      widgetHtml = await fs.readFile(file, "utf8");
      return widgetHtml;
    } catch {
    }
  }
  return '<!doctype html><meta charset="utf-8"><body style="font:14px system-ui;padding:24px">SideNote UI was not found next to the MCP server.</body>';
}
function send(message) {
  process.stdout.write(`${JSON.stringify(message)}
`);
}
async function main() {
  process.stdin.setEncoding("utf8");
  let buffer = "";
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      void handle(message).then((result) => {
        if (result) send(result);
      }).catch((error) => {
        if (typeof message.id === "number" || typeof message.id === "string") {
          send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: String(error) } });
        }
      });
    }
  });
  process.stdin.on("end", () => process.exit(0));
  await store.init();
}
void main();
