import { msg } from "./locale.ts";
import { codeBlocks, diagramKind } from "../src/diagrams.ts";
import { $, el, glyph, hhmm, type Row } from "./render.ts";
import type { Room, Send } from "./ui.ts";

type Block = { row: Row; lang: string; title: string; text: string; patch: boolean };
function fromFile(row: Row, path: string): Block {
  const lang = path.split(".").at(-1)?.toLowerCase() || "text";
  return { row, lang, title: path, text: row.text, patch: ["diff", "patch"].includes(lang) };
}
export function snippets(rows: Row[]) {
  const blocks: Block[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i],
      cmd = rows[i - 1];
    if (row.role === "output" && cmd?.role === "command") {
      const path = cmd.text.match(/^[/／]read\s+(.+)$/i)?.[1];
      if (path) blocks.push(fromFile(row, path));
    }
    if (row.role !== "assistant") continue;
    for (const { name, source: text } of codeBlocks(row.text.replace(/\r\n?/g, "\n"))) {
      const lang = name.split(/\s+/, 1)[0].toLowerCase().slice(0, 30) || diagramKind(name, text) || "text";
      const patch = lang === "diff" || lang === "patch";
      const file = patch
        ? text.match(/^\+\+\+ (?:b\/)?([^\t\n]+)/m)?.[1] || text.match(/^@@ (.+?) @@$/m)?.[1]
        : "";
      blocks.push({
        row,
        lang,
        title: file || name.slice(0, 70) || diagramKind(name, text) || msg("文本"),
        text,
        patch,
      });
    }
  }
  return blocks;
}
export function patchCounts(source: string) {
  let add = 0,
    remove = 0;
  for (const s of source.split("\n")) {
    if (s.startsWith("+") && !/^\+\+\+\s/.test(s)) add++;
    if (s.startsWith("-") && !/^---\s/.test(s)) remove++;
  }
  return { add, remove };
}

export type CodeTab = "all" | "diff" | "work";

// The preview owns the surface, clipboard and focus. This controller only
// indexes visible text and correlates explicit workspace commands by receipt.
export function inspector(o: {
  current: () => Room | undefined;
  rows: () => Row[];
  send: (q: Send) => Promise<unknown>;
  canWork: () => boolean;
  blocked: () => boolean;
  present: (title: string, parent: boolean, item?: Block) => void;
}) {
  const list = $("fileList"),
    note = $("fileNote");
  let room = "",
    dir = "",
    section: CodeTab = "all",
    lastListing = "";
  let block: Block | undefined,
    timer = 0;
  let request: { tx: string; path: string; kind: "read" | "ls" } | undefined;
  const active = () => !!room && o.current()?.id === room && (section !== "work" || o.canWork());
  function cancel() {
    clearTimeout(timer);
    request = undefined;
  }
  function clear() {
    cancel();
    room = dir = lastListing = note.textContent = "";
    block = undefined;
    list.replaceChildren();
  }
  function showNote(text: string) {
    note.textContent = text;
    note.hidden = !text;
  }
  function selection(item: Block) {
    if (!active()) return;
    block = item;
    o.present(item.title, true, item);
  }
  function addItem(name: string, icon: string, meta: string, choose: () => void, patch?: string) {
    const b = el("button", "fileItem");
    b.type = "button";
    b.append(glyph(icon), el("span", "fileName", name));
    if (patch !== undefined) {
      const counts = patchCounts(patch);
      b.append(el("span", "additions", "+" + counts.add), el("span", "deletions", "−" + counts.remove));
    }
    if (meta) b.append(el("small", "", meta));
    b.append(glyph("right"));
    b.onclick = choose;
    list.append(b);
  }
  function overview() {
    cancel();
    block = undefined;
    list.replaceChildren();
    showNote("");
    const work = section === "work";
    o.present(
      work ? dir || msg("工作目录") : section === "diff" ? msg("会话补丁") : msg("会话代码"),
      work && !!dir,
    );
    if (work) return;
    const entries = snippets(o.rows()).filter((b) => section !== "diff" || b.patch);
    if (!entries.length)
      showNote(section === "diff" ? msg("当前记录里还没有 Diff 补丁。") : msg("当前记录里还没有代码块。"));
    for (const b of entries)
      addItem(
        b.title,
        b.patch ? "documents" : "shellIcon",
        hhmm(b.row.at),
        () => selection(b),
        b.patch ? b.text : undefined,
      );
  }
  function listing(text: string) {
    lastListing = text;
    overview();
    if (text === "(empty)") return showNote(msg("空目录"));
    for (const name of text.split("\n")) {
      const folder = name.endsWith("/"),
        child = folder ? name.slice(0, -1) : name;
      // Only user-tapped, direct children of /ls can issue a request.
      if (
        !child ||
        child === ".." ||
        child === "." ||
        child !== child.trim() ||
        /[\/\\\u0000-\u001f\u007f]/.test(child)
      )
        continue;
      const next = dir ? dir + "/" + child : child;
      addItem(name, folder ? "folder" : "documents", "", () => void read(folder ? "ls" : "read", next));
    }
    if (!list.childElementCount) showNote(msg("此目录没有可预览的项目。"));
  }
  function fail(text: string) {
    overview();
    showNote(text);
    addItem(msg("重新列出目录"), "refreshIcon", "", () => void read("ls", dir));
  }
  function update() {
    const r = o.current();
    if (!r || !active() || !request) return;
    const op = request;
    const i = r.rows.findIndex((row) => row.role === "command" && row.receipt === op.tx);
    if (i < 0 || r.rows[i + 1]?.role !== "output") return;
    const row = r.rows[i + 1];
    cancel();
    if (op.kind === "ls") {
      dir = op.path;
      listing(row.text);
    } else selection(fromFile(row, op.path));
  }
  async function read(kind: "ls" | "read", target: string) {
    if (!active() || section !== "work" || request) return;
    if (o.blocked()) return fail(msg("连接恢复或上条操作结束后可重试。"));
    const line = "/" + kind + (target ? " " + target : "");
    if (line.length > 1024) return fail(msg("路径过长，无法预览。"));
    const id = crypto.randomUUID();
    overview();
    request = { tx: id, kind, path: target };
    showNote(kind === "ls" ? msg("正在列出目录…") : msg("正在读取文件…"));
    timer = window.setTimeout(() => {
      if (id === request?.tx && active()) fail(msg("等待超时，可回到会话查看回执。"));
    }, 16000);
    try {
      await o.send({ op: "command", room, tx: id, line });
      if (id === request?.tx) update();
    } catch {
      if (id === request?.tx && active())
        fail(
          kind === "read"
            ? msg("无法预览这个文件。仅支持工作目录中的文本。")
            : msg("无法打开目录，请返回后重试。"),
        );
    }
  }
  function back() {
    if (!active()) return;
    if (section !== "work") overview();
    else if (block) listing(lastListing);
    else if (dir && !request) void read("ls", dir.split("/").slice(0, -1).join("/"));
  }
  function refresh() {
    if (!active()) return;
    if (section === "work") void read("ls", dir);
    else overview();
  }
  return {
    clear,
    update,
    back,
    refresh,
    show(tab: CodeTab) {
      clear();
      room = o.current()?.id ?? "";
      section = tab;
      refresh();
    },
  };
}
