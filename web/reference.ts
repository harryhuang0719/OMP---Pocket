import { quantity, msg, onLanguageChange } from "./locale.ts";
import { closedLine, noteLine, resultKind, stateWord } from "./brief.ts";
import { askingTicket } from "./inbox.ts";
import { capture } from "./review-proof.ts";
import { reviews } from "./review.ts";
import type { Anchor, Annotation } from "./review-model.ts";
import type { Room, Catalog, Send } from "./ui.ts";
import { inspector, patchCounts, snippets, type CodeTab } from "./inspector.ts";
import {
  $,
  codeBox,
  copy,
  el,
  formatText,
  glyph,
  paintCode,
  toast,
  type NamedFile,
  type Row,
} from "./render.ts";
import { diagramKind } from "../src/diagrams.ts";
import type { viewport } from "./viewport.ts";
import type { Delivery } from "../src/transfer.ts";
import { roomRef, type Ticket, type ReadResult } from "../src/shared.ts";
import { units, verifiedFile, type Transport } from "./downloads.ts";
import { linePicker, quote, selectionIn, type Highlight, type ReadingPlace } from "./quote.ts";
import { reader } from "./media.ts";
import { artifactList, type ResultList, type ResultPlace } from "./artifacts.ts";
import type { OutputFiles } from "./artifact-model.ts";
import type { ReplyButton } from "./long-replies.ts";

// A file that a reply names, by the words of that reply. `back` returns to where it was tapped.
type Named = { room: string; row: string; path: string; back?: () => void };
const refusals: Record<string, Parameters<typeof msg>[0]> = {
  linkOutside: "文件不在这条会话的文件夹里，手机打不开。可让 OMP 放进 Pocket-Out。",
  linkPrivate: "隐藏文件和密钥类文件只留在电脑上。",
  linkType: "这种格式不能在手机上打开。",
  linkGone: "找不到这个文件，可能已移动或删除。",
  linkSize: "文件超过 48 MB，请在电脑上打开。",
  linkCloud: "文件还在 iCloud，请先在电脑上打开一次。",
  noProject: "这条会话没有可读取的文件夹。",
  view: "文件需在可控制的会话里查看。",
  observer: "请先连接电脑。",
};

export function reference(o: {
  current: () => Room | undefined;
  rooms: () => Room[];
  rows: () => Row[];
  command: (q: Send) => Promise<unknown>;
  blocked: () => boolean;
  jump: (row: Row, block?: number) => void;
  more: () => boolean;
  earlier: () => Promise<void>;
  continuation: ReplyButton;
  catalog: () => Catalog;
  allowed: () => boolean;
  demo: boolean;
  resume: (ref: string) => void;
  choose: (id: string) => void;
  send: Transport;
  layout: ReturnType<typeof viewport>;
  leaveMenu: () => void;
  leaveReading: () => void;
  insert: (text: string) => void;
  forget: (id: string) => Promise<boolean>;
}) {
  const shell = $("shell"),
    pane = $("reference"),
    body = $("refOutput"),
    scroll = $("refScroll");
  const title = $("refTitle"),
    status = $("refStatus"),
    save = $<HTMLAnchorElement>("refSave");
  let active = false,
    full = false,
    owner = "",
    generation = 0,
    token: AbortController | undefined;
  let url = "",
    reading: ReturnType<typeof reader> | undefined,
    clipboard = "",
    source: Delivery | undefined,
    named: Named | undefined,
    visibleFile: File | undefined;
  let ticket: Ticket | undefined,
    grantRequired = false,
    clip: Row | undefined,
    part: string | undefined,
    language = "";
  const seen = new Map<string, string>();
  const places = new Map<string, ReadingPlace>();
  let placeKey = "",
    highlight: Highlight | undefined,
    selection: ReturnType<typeof selectionIn>;
  const pickLines = linePicker(),
    quoteButton = $<HTMLButtonElement>("refQuote");
  const canQuote = () =>
    active &&
    o.allowed() &&
    o.current()?.access === "control" &&
    !o.current()?.lab &&
    (!ticket || ticket.ref === roomRef(o.current()));
  const sourcePre = () => body.querySelector<HTMLElement>(".article-doc > pre, .diagram-only pre");
  function offer(h?: Highlight) {
    highlight = h;
    // Notes follow the versions of an output. A file that a reply names is not one.
    const canAnnotate = !!h && !!source && !named && mode === "file" && canQuote();
    review.offer(canAnnotate, h?.where.startsWith("第 ") ? msg("批注此页") : msg("批注"));
    quoteButton.hidden = !h || !canQuote();
    const pre = sourcePre();
    const cell = h?.where.match(/」 ([A-Z]+\d+(?::[A-Z]+\d+)?)$/);
    quoteButton.textContent = pre
      ? msg("引用行")
      : cell
        ? msg("引用 ") + cell[1]
        : h?.where.startsWith("第 ")
          ? msg("引用此页")
          : h?.where.startsWith("工作表")
            ? msg("引用表格")
            : msg("引用");
    quoteButton.title = cell ? msg("点第二格扩展范围，点这里加入草稿") : msg("引用到当前草稿");
    selection = undefined;
  }
  function selected() {
    const pre = sourcePre();
    return selectionIn(pre ?? body);
  }
  quoteButton.onpointerdown = () => {
    selection = selected();
  };
  quoteButton.onclick = () => {
    const id = generation;
    if (!highlight || !valid(id) || !canQuote()) return;
    const label = source
      ? (source.folder ? source.folder + "/" : "") + source.name
      : title.textContent || msg("会话");
    const range = selection ?? selected();
    selection = undefined;
    const insert = (s: string) => {
      if (!valid(id) || !canQuote()) return;
      if (full) {
        full = false;
        $("refFull").replaceChildren(glyph("expandPage"));
        $("refFull").setAttribute("aria-label", msg("全屏预览"));
        o.layout.setRef(true, false);
      }
      o.insert(s);
    };
    if (sourcePre() && clipboard) return pickLines.show(label, clipboard, range, insert);
    const snippet =
      (highlight.where.startsWith("工作表") ? highlight.excerpt : range?.value) ||
      highlight.excerpt ||
      (mode === "reply" ? clipboard : undefined);
    insert(quote(label, { ...highlight, excerpt: snippet }));
  };
  let mode: "list" | "reply" | "file" | "task" | "code" | "collection" | "artifact" = "list";
  let origin: Row | undefined, originBlock: number | undefined;
  let album: { view: ResultList; stamp?: string; reload: () => Promise<void> } | undefined;
  let returnTo: ResultPlace | undefined;
  const tabs = $("fileTabs"),
    index = $("inspector"),
    backButton = $("refBack");
  const canWork = () =>
    o.allowed() && o.current()?.access === "control" && o.current()?.info?.kind === "workspace";
  function selectTab(tab: CodeTab | "files") {
    tabs.hidden = false;
    $("workFiles").hidden = !canWork();
    for (const b of tabs.querySelectorAll("button"))
      b.setAttribute("aria-pressed", String(b.dataset.tab === tab));
  }
  function diffStats(value: string) {
    const count = patchCounts(value);
    status.replaceChildren(
      el("span", "additions", "+" + count.add),
      " ",
      el("span", "deletions", "−" + count.remove),
    );
  }
  const codeIndex = inspector({
    current: o.current,
    rows: o.rows,
    send: o.command,
    blocked: o.blocked,
    canWork,
    present(label, parent, item) {
      if (mode !== "code" || !active) return;
      title.textContent = title.title = label;
      status.textContent = clipboard = "";
      body.replaceChildren();
      body.hidden = !item;
      index.hidden = tabs.hidden = !!item;
      origin = item?.row;
      $("fileOrigin").hidden = !item;
      $("refWrap").hidden = $("refCopy").hidden = true;
      $("refRefresh").hidden = !!item;
      offer();
      backButton.hidden = !parent;
      if (item) {
        text(item.text, item.lang);
        if (item.patch) diffStats(item.text);
      }
      scroll.scrollTop = scroll.scrollLeft = 0;
      $("workFiles").hidden = !canWork();
      if (!document.activeElement?.matches("input,textarea") && !document.querySelector("dialog[open]")) {
        const target = parent ? backButton : tabs.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
        target?.focus({ preventScroll: true });
      }
    },
  });
  function codes(tab: CodeTab) {
    if (!o.current() || (tab === "work" && !canWork())) return;
    if (active) o.leaveMenu();
    ticket = undefined;
    show("code", msg("预览"), tab === "work");
    selectTab(tab);
    codeIndex.show(tab);
  }
  for (const b of tabs.querySelectorAll("button"))
    b.onclick = () => {
      const tab = b.dataset.tab;
      if (tab === "files") void directory();
      else if (tab === "all" || tab === "diff" || tab === "work") codes(tab);
    };
  const currentId = () => o.current()?.id ?? "";
  const canRead = () =>
    o.allowed() &&
    (ticket
      ? o.catalog().library?.completed.some((t) => t.id === ticket?.id) === true
      : o.current()?.access === "control" && !o.current()?.lab);
  const valid = (v: number) =>
    active && generation === v && currentId() === owner && (!grantRequired || canRead());
  function sampleFiles() {
    const demoFile = new File(
      [
        msg(
          "样本,采集日期,更新日期,结果\nA01,12/01,12/03,通过\nA02,12/01,12/03,通过\nA03,—,12/04,待补\nA04,12/02,12/04,通过\nA05,12/02,12/04,通过\nA06,12/03,12/05,通过\nA07,12/03,—,待补\nA08,12/04,12/05,通过\n",
        ),
      ],
      msg("样本检查.csv"),
      { type: "text/csv" },
    );
    const demoEntry: Delivery = {
      name: demoFile.name,
      folder: "Pocket-Out",
      key: "demo-sheet",
      modified: Date.now(),
      size: demoFile.size,
    };
    const extraDemo = new File(
      [msg("样本导入复核\n本批共 8 条记录。\nA03 缺采集日期，A07 缺更新日期。\n两条记录待补齐后再导入。\n")],
      msg("复核说明.txt"),
      { type: "text/plain" },
    );
    const revisedDemo = new File(
      [
        msg(
          "样本,采集日期,更新日期,结果\nA01,12/01,12/03,通过\nA02,12/01,12/03,通过\nA03,12/02,12/04,已补齐\nA04,12/02,12/04,通过\nA05,12/02,12/04,通过\nA06,12/03,12/05,通过\nA07,12/03,12/05,已补齐\nA08,12/04,12/05,通过\n",
        ),
      ],
      demoFile.name,
      { type: "text/csv" },
    );
    return { demoFile, demoEntry, extraDemo, revisedDemo };
  }
  let { demoFile, demoEntry, extraDemo, revisedDemo } = sampleFiles();
  const revisions = new Map<string, Map<string, { file: File; item: Delivery }>>();
  onLanguageChange(() => {
    // Once a file has been opened, its identity is part of the review.
    if (o.demo && !revisions.size) ({ demoFile, demoEntry, extraDemo, revisedDemo } = sampleFiles());
    if (!active) return;
    if (album) return void collection("", album.view.place());
    offer(highlight);
    if (mode === "reply") title.textContent = language ? msg("代码 · ") + language : msg("回复预览");
    $("refFull").setAttribute("aria-label", full ? msg("恢复分栏") : msg("全屏预览"));
  });
  function demoFiles(room: string) {
    let entries = revisions.get(room);
    if (!entries) {
      entries = new Map([
        [demoFile.name, { file: demoFile, item: demoEntry }],
        [
          extraDemo.name,
          {
            file: extraDemo,
            item: { ...demoEntry, key: "demo-text", name: extraDemo.name, size: extraDemo.size },
          },
        ],
      ]);
      revisions.set(room, entries);
    }
    return entries;
  }
  function examples(id: string) {
    return Array.from(demoFiles(id).values(), (d) => d.item);
  }
  function example(room: string, item: Delivery) {
    const v = demoFiles(room).get(item.name);
    if (!v || v.item.key !== item.key) throw Error("changed");
    return v.file;
  }
  function replaceDemo(room: string, file: File) {
    const entries = demoFiles(room),
      prior = entries.get(file.name);
    if (!prior) return;
    entries.set(file.name, {
      file,
      item: {
        ...prior.item,
        key: crypto.randomUUID(),
        size: file.size,
        modified: prior.item.modified + 60000,
      },
    });
  }
  function revisedExamples(id: string, keys: string[]) {
    if (!o.demo) return;
    for (const { file, item } of demoFiles(id).values()) {
      if (!keys.includes(item.key)) continue;
      if (item.name === extraDemo.name)
        replaceDemo(
          id,
          new File(
            [msg("样本导入复核\n本批共 8 条记录。\nA03、A07 的缺失日期已补齐。\n请核对来源后再导入。")],
            item.name,
            { type: "text/plain" },
          ),
        );
      else if (item.key === demoEntry.key) replaceDemo(id, revisedDemo);
      else
        replaceDemo(
          id,
          new File(
            [
              msg(
                "样本,采集日期,更新日期,结果\nA01,12/01,12/03,通过\nA02,12/01,12/03,通过\nA03,12/02,12/04,已核对\nA04,12/02,12/04,通过\nA05,12/02,12/04,通过\nA06,12/03,12/05,通过\nA07,12/03,12/05,已核对\nA08,12/04,12/05,通过\n",
              ),
            ],
            item.name,
            { type: "text/csv" },
          ),
        );
    }
  }
  const review = reviews({
    ...o,
    list: async (id, signal) =>
      o.demo ? examples(id) : (await o.send({ op: "files", room: id }, signal)).files,
    receipt: async (room, tx) =>
      (await o.send({ op: "receipt", room, tx }, AbortSignal.timeout(6000))).status,
    openFiles: () => void directory(),
    revisedExamples,
    read: async (b, n, item, signal) => {
      const permitted = () =>
        !signal.aborted && currentId() === b.room && o.allowed() && o.current()?.access === "control";
      const file = o.demo
        ? example(b.room, item)
        : await verifiedFile(item, b.room, o.send, permitted, () => {}, signal);
      if (!permitted()) throw Error("closed");
      return capture(file, { file: item, place: n.place, mark: n.mark }, permitted);
    },
    locate,
    simulate: () => {
      const key = currentId();
      if (!o.demo || !key) return false;
      if (demoFiles(key).get(demoFile.name)?.item.key !== demoEntry.key) {
        toast(msg("示例已换版，刷新演示可重置。"));
        return false;
      }
      replaceDemo(key, revisedDemo);
      return true;
    },
  });
  const annotate = $("refAnnotate");
  annotate.onpointerdown = () => {
    selection = selected();
  };
  annotate.onclick = () => {
    const g = generation;
    if (!highlight || !source || !reading || !valid(g) || !canQuote()) return;
    const range = selection ?? selected();
    selection = undefined;
    const file = source,
      place = reading.place();
    const savePin = (mark: Highlight) => {
      if (valid(g) && canQuote() && source === file && visibleFile) {
        const a = { file, place, mark };
        const permit = () => valid(g) && canQuote() && source === file;
        review.add(
          a,
          capture(
            visibleFile,
            a,
            permit,
            body.querySelector<HTMLCanvasElement>("canvas.pdf-page") ?? undefined,
          ),
        );
      }
    };
    if (sourcePre() && clipboard) return pickLines.show(file.name, clipboard, range, () => {}, savePin);
    savePin({ ...highlight, excerpt: highlight.excerpt || range?.value });
  };
  async function locate(pin: Annotation, item: Delivery): Promise<Anchor | undefined> {
    if (!o.allowed() || o.current()?.access !== "control" || o.current()?.lab) return;
    ticket = undefined;
    const start = generation;
    const loaded = await receive(item, undefined, pin.place);
    if (!loaded || !valid(start + 1) || !reading || !canQuote() || source?.key !== item.key) return;
    // Wait until the reader restores the document's own scroll position.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (
      !valid(start + 1) ||
      !reading ||
      !reading.locate(pin.mark, pin.place) ||
      !highlight ||
      highlight.where !== pin.mark.where
    )
      return;
    const mark = highlight;
    if (!pin.mark.target && pin.file.key === item.key) return { ...pin, file: item };
    const a = { file: item, place: reading.place(), mark };
    if (!visibleFile) return;
    return capture(
      visibleFile,
      a,
      () => valid(start + 1) && canQuote(),
      body.querySelector<HTMLCanvasElement>("canvas.pdf-page") ?? undefined,
    );
  }
  function show(kind: typeof mode, label: string, requires = false) {
    if (!active) o.leaveMenu();
    owner = currentId();
    active = true;
    release();
    mode = kind;
    grantRequired = requires;
    title.textContent = label;
    title.title = label;
    backButton.hidden = mode === "list" || mode === "task";
    const up = mode === "code";
    backButton.title = up ? msg("返回上一级") : msg("预览目录");
    backButton.setAttribute("aria-label", backButton.title);
    backButton.replaceChildren(glyph(up ? "right" : "folder"));
    backButton.classList.toggle("back-level", up);
    if (mode === "list") selectTab("files");
    $("refRefresh").hidden = mode === "reply" && part !== undefined;
    $("refResume").hidden = !ticket || roomRef(o.current()) === ticket.ref;
    $("refForget").hidden = kind !== "task";
    $("refForget").textContent = msg("移除记录");
    delete $("refForget").dataset.ask;
    $("refFull").setAttribute("aria-label", full ? msg("恢复分栏") : msg("全屏预览"));
    $("refFull").replaceChildren(glyph(full ? "shrinkPage" : "expandPage"));
    o.layout.setRef(true, full);
    scroll.scrollLeft = scroll.scrollTop = 0;
    token = new AbortController();
    return generation;
  }
  function release() {
    generation++;
    codeIndex.clear();
    if (placeKey && reading) {
      places.delete(placeKey);
      places.set(placeKey, reading.place());
      if (places.size > 24) places.delete(places.keys().next().value!);
    }
    placeKey = "";
    pickLines.close();
    offer();
    tabs.hidden = index.hidden = $("fileOrigin").hidden = true;
    body.hidden = false;
    origin = originBlock = album = returnTo = undefined;
    token?.abort();
    token = undefined;
    reading?.close();
    reading = undefined;
    if (url) URL.revokeObjectURL(url);
    url = clipboard = "";
    source = named = undefined;
    visibleFile = undefined;
    body.replaceChildren();
    status.textContent = "";
    $("refPages").hidden = true;
    $("refPages").replaceChildren();
    for (const id of ["refWrap", "refCopy", "refShare", "refSave", "refResume"]) $(id).hidden = true;
    $("refShare").onclick = null;
    save.removeAttribute("href");
    save.download = "";
    pane.classList.remove("file-open");
  }
  function close(restoreFocus = true) {
    if (!active) return;
    release();
    active = full = grantRequired = false;
    owner = language = "";
    ticket = clip = part = undefined;
    title.textContent = title.title = "";
    o.layout.setRef(false);
    if (restoreFocus) {
      const target = ["refToggle", "sessionMeta", "openInfo", "input"].find(
        (id) => $(id).getBoundingClientRect().width && !$(id).matches(":disabled"),
      );
      if (target) $(target).focus({ preventScroll: true });
    }
  }
  function lastReply() {
    return o.rows().findLast((x) => x.role === "assistant" || x.role === "output");
  }
  function text(value: string, lang?: string, where?: string) {
    const node = el("div", "text article-doc");
    if (lang && diagramKind(lang, value)) {
      node.classList.add("diagram-only");
      node.append(codeBox(value, lang));
    } else if (lang) {
      const pre = el("pre", "");
      paintCode(pre, value, lang);
      node.append(pre);
    } else
      formatText(
        node,
        value,
        undefined,
        mode === "reply" && !!clip?.more && value.length < clip.more.total,
        true,
      );
    body.append(node);
    clipboard = value;
    offer({ where: where ?? (lang || "最近回复"), excerpt: lang ? undefined : value });
    $("refCopy").hidden = false;
    $("refWrap").hidden = !node.querySelector("pre");
  }
  function display(row: Row, code?: string, lang?: string) {
    ticket = undefined;
    clip = row;
    part = code;
    language = lang || "";
    show("reply", code === undefined ? msg("回复预览") : msg("代码 · ") + (lang || "text"));
    text(code ?? row.text, code !== undefined ? language || "text" : undefined);
    if (code === undefined && row.more) {
      const article = body.firstElementChild!;
      article.prepend(o.continuation(row));
      article.append(o.continuation(row));
    }
    if (code !== undefined) {
      origin = row;
      $("fileOrigin").hidden = false;
      if (language === "diff" || language === "patch") diffStats(code);
    }
  }
  function latest() {
    const r = lastReply();
    if (!r) return toast(msg("暂无可预览的回复。"));
    display(r);
  }
  function option(icon: string, primary: string, secondary: string, action: () => void) {
    const b = el("button", "preview-entry");
    b.type = "button";
    const a = el("span", "");
    a.append(el("strong", "", primary), el("small", "", secondary));
    b.append(glyph(icon), a, glyph("right"));
    b.onclick = action;
    body.append(b);
  }
  function action(name: string, run: () => void) {
    const b = el("button", "preview-action", name);
    b.type = "button";
    b.onclick = run;
    body.append(b);
  }
  function files(list: Delivery[]) {
    const history = [...places.keys()].reverse();
    const key = (d: Delivery) => history.indexOf(owner + "/" + d.key);
    const sorted = ticket
      ? list
      : list.slice().sort((a, b) => (key(a) < 0 ? 99 : key(a)) - (key(b) < 0 ? 99 : key(b)));
    for (const item of sorted)
      option(
        "documents",
        item.name,
        (!ticket && key(item) >= 0 ? msg("看过 · ") : "") +
          (item.folder || msg("工作区")) +
          " · " +
          units(item.size),
        () => void receive(item),
      );
  }
  function note(s: string) {
    body.append(el("p", "file-note", s));
  }
  function resultBack(place: ResultPlace, row?: Row) {
    returnTo = place;
    origin = row;
    $("fileOrigin").hidden = !row;
    backButton.title = msg("返回成果集");
    backButton.setAttribute("aria-label", backButton.title);
    backButton.classList.add("back-level");
    backButton.replaceChildren(glyph("right"));
    backButton.focus({ preventScroll: true });
  }
  function resultStamp() {
    // Files can be visible before the host settles the turn and associates
    // the version with its reply. Observe that receipt, not just file changes.
    const book = o.catalog().library;
    const completion = book?.completed.find((item) => item.room === owner && item.count);
    return (book?.outputs?.[owner]?.stamp ?? "") + "/" + (completion?.id ?? "");
  }
  function collection(query = "", restore?: ResultPlace) {
    const room = o.current();
    if (!room) return toast(msg("先打开一条会话。"));
    if (!active) full = document.documentElement.clientWidth < 640;
    ticket = undefined;
    const includeFiles = canRead() && (o.demo || (o.catalog().version ?? 0) >= 7);
    const id = show("collection", msg("会话成果集"), includeFiles);
    const view = artifactList({
      root: body,
      scroll,
      rows: o.rows,
      files: includeFiles,
      more: o.more,
      earlier: o.earlier,
      continuation: o.continuation,
      query,
      restore,
      open(item, place) {
        if (!valid(id)) return;
        const row = item.from?.row;
        if (row && !o.rows().some((r) => r.id === row.id && r.text === row.text)) {
          toast(msg("该内容已不在当前可见记录中"));
          return view.update();
        }
        if (item.kind === "file") {
          if (!canRead()) return close(false);
          void receive(item.file);
        } else {
          show("artifact", item.title);
          text(item.text, item.lang, item.kind === "table" ? msg("表格") : item.lang);
          if (item.lang === "diff" || item.lang === "patch") diffStats(item.text);
          originBlock = item.block;
          $("refRefresh").hidden = true;
        }
        resultBack(place, row);
      },
    });
    let revision = 0;
    async function reload() {
      if (!includeFiles || !valid(id) || !canRead()) return;
      const request = ++revision;
      try {
        const result: OutputFiles = o.demo
          ? { files: examples(owner) }
          : await o.send({ op: "files", room: owner }, token?.signal);
        if (request === revision && valid(id) && canRead()) view.update(result);
      } catch {
        if (request === revision && valid(id)) view.update(null);
      }
    }
    album = { view, stamp: resultStamp(), reload };
    void reload();
    if (!restore) $("refClose").focus({ preventScroll: true });
  }
  async function directory(auto = false) {
    const current = o.current();
    if (!current) return;
    ticket = undefined;
    const can = canRead() && (o.demo || (o.catalog().version ?? 0) >= 7);
    const id = show("list", msg("预览"), can);
    const reply = lastReply();
    body.textContent = msg("正在读取成果…");
    let items: Delivery[] = [],
      failed = false;
    if (can) {
      try {
        items = o.demo ? examples(owner) : (await o.send({ op: "files", room: owner }, token?.signal)).files;
      } catch {
        failed = true;
      }
    }
    if (!valid(id)) return;
    if (can && !canRead()) return close(false);
    if (auto && !items.length && reply && !failed) {
      display(reply);
      selectTab("files");
      return;
    }
    body.replaceChildren();
    const state = o.catalog().library?.outputs?.[owner];
    if (state && !failed) seen.set(owner, state.stamp);
    status.textContent = items.length ? quantity(items.length, " 个文件") : "";
    update();
    option("folder", msg("会话成果集"), msg("查看本会话的图表、表格、文件和代码"), () => collection());
    if (reply) option("shellIcon", msg("最近回复"), reply.text.slice(0, 96), latest);
    if (clip && part !== undefined && current.rows.some((r) => r.id === clip?.id))
      option("pin", msg("固定代码"), language || "text", () => display(clip!, part, language));
    if (can) {
      files(items);
      if (failed) {
        note(msg("无法读取成果，可能已切换会话。"));
        action(msg("重试"), () => void directory());
      } else if (!items.length) {
        note(
          current.info?.kind === "workspace"
            ? msg("工作区还没有可预览的成果。")
            : msg("将最终文件放到项目的 Pocket-Out 文件夹，即可在这里预览。"),
        );
        action(msg("将保存要求加入草稿"), () =>
          o.insert(msg("请把本次最终成果保存到当前工作目录下的 Pocket-Out 文件夹。")),
        );
      }
    } else note(current.lab ? msg("测试环境只支持回复预览。") : msg("文件需在可控制的会话里查看。"));
  }
  // The same word as in its row.
  function wordOf(t: Ticket) {
    const room = o.rooms().find((x) => roomRef(x) === t.ref),
      asks = !!room && askingTicket(room, o.catalog().library?.completed ?? [])?.id === t.id;
    return stateWord(asks ? "question" : resultKind(t));
  }
  const interruption = (t: Ticket) =>
    closedLine(t.at, true, !!o.catalog().awaited?.some((a) => a.ref === t.ref));
  async function task(t: Ticket, fast = false) {
    if (!o.allowed()) {
      toast(msg("请先连接电脑。"));
      return false;
    }
    ticket = t;
    full = roomRef(o.current()) !== t.ref;
    const id = show("task", msg("任务结果"), true);
    $("refClose").focus({ preventScroll: true });
    body.textContent = msg("读取记录…");
    try {
      const r = (await o.send({ op: "result", id: t.id }, token?.signal)) as ReadResult;
      if (!valid(id)) return;
      title.textContent = r.title;
      title.title = r.title;
      if (r.files.length && roomRef(o.current()) === t.ref)
        seen.set(owner, o.catalog().library?.outputs?.[owner]?.stamp ?? "");
      status.textContent = wordOf(t);
      body.replaceChildren();
      if (fast && t.kind === "finished" && !r.missing && t.count === 1 && r.files.length === 1)
        return await receive(r.files[0]);
      if (fast && t.kind === "finished" && !r.missing && r.answer && t.format === "patch") {
        const patch = snippets([{ id: t.id, role: "assistant", at: t.at, text: r.answer }]).find(
          (b) => b.patch,
        );
        if (patch) {
          title.textContent = patch.title;
          title.title = r.title;
          text(patch.text, patch.lang);
          diffStats(patch.text);
          const item = o.current()?.rows.find((r) => r.role === "assistant" && r.text === patch.row.text);
          if (item && roomRef(o.current()) === t.ref) {
            origin = item;
            $("fileOrigin").hidden = false;
          }
          return true;
        }
      }
      files(r.files);
      if (r.notice) note(noteLine(r.notice, r.until));
      if (t.cut) note(interruption(t));
      if (r.answer) text(r.answer);
      else if (!r.files.length && !r.notice && !t.cut)
        note(msg("该任务没有可读取的最终回复。可从历史预览原会话。"));
      if (r.missing) note(msg("部分原始内容已变化或无法访问。"));
      return !r.missing && (!!r.answer || !!r.files.length || t.kind !== "finished");
    } catch {
      if (!valid(id)) return;
      body.textContent = msg("这条记录当前不可读取。请从最近会话核对。");
      if (!t.cut) return;
      status.textContent = wordOf(t);
      note(interruption(t));
    }
  }
  async function receive(item: Delivery, ready?: File, restore?: ReadingPlace, from?: Named) {
    if (!canRead()) return toast(msg("请先连接电脑。"));
    const id = show("file", item.name, true),
      job = ticket;
    source = item;
    named = from;
    if (from) {
      backButton.title = msg("返回对话");
      backButton.setAttribute("aria-label", backButton.title);
      backButton.classList.add("back-level");
      backButton.replaceChildren(glyph("right"));
    }
    const progress = el("progress", "");
    progress.max = item.size;
    progress.value = 0;
    const hint = el("p", "file-note", msg("正在取回 · ") + units(item.size));
    body.append(hint, progress);
    action(msg("取消"), () => void back());
    try {
      const file =
        ready ??
        (o.demo
          ? example(owner, item)
          : await verifiedFile(
              item,
              job?.id || owner,
              o.send,
              () => valid(id),
              (n) => {
                progress.value = n;
                hint.textContent = msg("取回 ") + Math.floor((n / item.size) * 100) + "%";
              },
              token?.signal,
            ));
      if (!valid(id)) return;
      visibleFile = file;
      pane.classList.add("file-open");
      url = URL.createObjectURL(file);
      save.href = url;
      save.rel = "noopener noreferrer";
      save.download = file.name;
      save.hidden = false;
      status.textContent = units(file.size);
      if (navigator.canShare?.({ files: [file] })) {
        $("refShare").hidden = false;
        $("refShare").onclick = async () => {
          if (valid(id))
            try {
              await navigator.share({ files: [file] });
            } catch (e) {
              if ((e as Error)?.name !== "AbortError") toast(msg("请先保存原件。"));
            }
        };
      }
      placeKey = owner + "/" + item.key;
      reading = reader(
        body,
        () => valid(id),
        (h) => {
          if (valid(id)) offer(h);
        },
        restore ?? places.get(placeKey),
      );
      body.textContent = msg("正在排版…");
      try {
        if ((await reading.open(file, url)) === false) return false;
      } catch {
        if (valid(id)) body.textContent = msg("当前格式、大小或加密方式不支持内嵌预览。可以保存原件。");
        return false;
      }
      if (!valid(id)) return;
      clipboard = reading.copy();
      if (highlight) offer(highlight);
      $("refCopy").hidden = !clipboard;
      $("refWrap").hidden = !body.querySelector("pre");
      return true;
    } catch {
      if (!valid(id)) return;
      body.replaceChildren();
      note(msg("文件已更新、会话已关闭或网络中断，请重新选择。"));
      action(msg("返回目录"), back);
    }
  }
  // Only the host can say whether a name leads to a file of this session.
  async function find(q: Named): Promise<Delivery> {
    if (o.demo) {
      const item = examples(q.room).find((f) => q.path.endsWith("/" + f.name));
      if (!item) throw Error("linkGone");
      return item;
    }
    return o.send({ op: "named", room: q.room, row: q.row, path: q.path });
  }
  let finding = 0;
  document.addEventListener("file-named", (e) => {
    const link = e.target as HTMLElement,
      { path } = (e as CustomEvent<NamedFile>).detail,
      room = currentId(),
      at = generation,
      turn = ++finding;
    // The pane shows one reply, a part of one, or the saved reply of a task.
    const here = body.contains(link),
      task = here && mode === "task" ? ticket : undefined,
      shown = here && mode === "reply" ? clip : undefined,
      row = task
        ? ""
        : here
          ? ((mode === "reply" ? clip : origin)?.id ?? "")
          : (link.closest<HTMLElement>("[data-row]")?.dataset.row ?? "");
    if (!o.allowed()) return toast(msg("请先连接电脑。"));
    if (!o.demo && !o.catalog().named) return toast(msg("请先更新电脑上的 Pocket，再打开文件。"));
    const code = part,
      lang = language;
    const q: Named = {
      room: task?.id ?? room,
      row,
      path,
      back: shown ? () => display(shown, code, lang) : undefined,
    };
    link.setAttribute("aria-busy", "true");
    void find(q)
      .then(
        (item) => {
          if (turn !== finding || room !== currentId() || at !== generation) return;
          o.leaveReading();
          if (!task) ticket = undefined;
          if (!active) full = document.documentElement.clientWidth < 640;
          void receive(item, undefined, undefined, q);
        },
        (error) => {
          if (turn !== finding || room !== currentId()) return;
          const reason = error instanceof Error ? error.message : String(error);
          toast(msg(refusals[reason] ?? "没能打开这个文件，请重新连接后再试。"));
        },
      )
      .finally(() => link.removeAttribute("aria-busy"));
  });
  function back() {
    if (named && !ticket) return named.back ? named.back() : close();
    if (returnTo) return collection("", returnTo);
    if (mode === "code") return codeIndex.back();
    if (ticket) void task(ticket);
    else void directory();
  }
  async function fresh(item: Delivery) {
    const id = generation,
      position = reading?.place(),
      q = named;
    if (!valid(id) || !canRead()) return;
    if (q) {
      try {
        const next = await find(q);
        if (valid(id)) void receive(next, undefined, position, q);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (valid(id)) toast(msg(refusals[reason] ?? "暂时无法刷新，请重新打开目录。"));
      }
      return;
    }
    if (ticket) return receive(item, undefined, position);
    const place = returnTo;
    if (o.demo) {
      const refreshed = receive(
        examples(owner).find((f) => f.name === item.name) ?? item,
        undefined,
        position,
      );
      if (place) resultBack(place);
      return refreshed;
    }
    // Refresh only the same named file in the same live outbox. A closed
    // task stays pinned to its recorded version.
    const btn = $<HTMLButtonElement>("refRefresh");
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const { files, origins }: OutputFiles = await o.send({ op: "files", room: owner }, token?.signal);
      if (!valid(id) || !canRead()) return;
      const found = (files as Delivery[]).filter((f) => f.name === item.name && f.folder === item.folder);
      if (found.length !== 1) {
        toast(msg("原文件已移除或移名，请回到预览目录。"));
        return;
      }
      const state = o.catalog().library?.outputs?.[owner];
      if (state) seen.set(owner, state.stamp);
      if (position) places.set(owner + "/" + found[0].key, position);
      const refreshed = receive(found[0], undefined, position);
      if (place)
        resultBack(
          place,
          o.rows().find((row) => row.id === origins?.[found[0].key]),
        );
      await refreshed;
    } catch {
      if (valid(id)) toast(msg("暂时无法刷新，请重新打开目录。"));
    } finally {
      btn.disabled = false;
    }
  }
  function refresh() {
    if (album) return collection("", album.view.place());
    if (mode === "code") return codeIndex.refresh();
    if (mode === "file" && source) return void fresh(source);
    if (mode === "reply") return latest();
    back();
  }
  function toggle() {
    if (active) return close();
    if (!o.current()) return toast(msg("先打开一条会话。"));
    void directory(true);
  }
  function update(changed = false) {
    const s = o.current();
    if (active && !valid(generation)) close(false);
    // The owner may answer below the page, which stays open.
    if (active && mode === "task" && ticket && status.textContent === stateWord("question"))
      status.textContent = wordOf(ticket);
    if (changed && active && mode === "reply" && clip?.more) {
      const latest = o.rows().find((row) => row.id === clip!.id);
      if (!latest?.more || (part !== undefined && clip.text !== latest.text)) close(false);
      else if (clip.text !== latest.text) {
        const top = scroll.scrollTop;
        display(latest);
        scroll.scrollTop = top;
      }
    }
    if (
      changed &&
      returnTo &&
      origin &&
      !o.rows().some((r) => r.id === origin!.id && r.text === origin!.text)
    )
      close(false);
    if (album) {
      if (changed) album.view.update();
      const stamp = resultStamp();
      if (stamp !== album.stamp) {
        album.stamp = stamp;
        void album.reload();
      }
    }
    quoteButton.hidden = !canQuote() || !highlight;
    review.sync();
    if (!o.allowed()) {
      places.clear();
      seen.clear();
      pickLines.close();
    }
    if (active && mode === "code") {
      if (grantRequired && !canWork()) close(false);
      else codeIndex.update();
    }
    $("workFiles").hidden = !canWork();
    $<HTMLButtonElement>("refToggle").disabled = !s;
    const summary = s && o.catalog().library?.outputs?.[s.id];
    const notice = $("outputHint");
    notice.hidden = !summary?.total || !canRead() || !s || !!s.lab;
    if (!notice.hidden && summary) {
      notice.querySelector("span")!.textContent =
        summary.count && seen.get(s!.id) !== summary.stamp
          ? quantity(summary.count, " 份新成果 · 打开预览")
          : msg("预览成果 · ") + summary.total;
    }
    if (
      active &&
      mode === "file" &&
      !ticket &&
      source &&
      !named &&
      summary &&
      summary.count &&
      seen.get(s!.id) !== summary.stamp
    ) {
      status.textContent = msg("有新成果");
    }
  }
  $("refToggle").onclick = toggle;
  $("refBack").onclick = back;
  $("refRefresh").onclick = refresh;
  $("refClose").onclick = () => close();
  $("refForget").onclick = async () => {
    const btn = $("refForget"),
      t = ticket;
    if (!t || !canRead()) return;
    if (btn.dataset.ask !== t.id) {
      btn.dataset.ask = t.id;
      btn.textContent = msg("确认移除");
      toast(msg("只移除此任务记录，文件和会话保留。"));
      window.setTimeout(() => {
        if (btn.dataset.ask === t.id) {
          delete btn.dataset.ask;
          btn.textContent = msg("移除记录");
        }
      }, 3500);
      return;
    }
    if ((await o.forget(t.id)) && ticket === t) close();
  };
  $("fileOrigin").onclick = () => {
    const row = origin,
      block = originBlock;
    if (!row || !valid(generation)) return;
    const room = owner;
    close(false);
    requestAnimationFrame(() => {
      if (currentId() !== room || active) return;
      if (document.activeElement === document.body) $("feed").focus({ preventScroll: true });
      o.jump(row, block);
    });
  };
  $("refCopy").onclick = () => void copy(clipboard);
  $("refWrap").onclick = () =>
    $("refWrap").setAttribute("aria-pressed", String(pane.classList.toggle("ref-wrap")));
  $("refFull").onclick = () => {
    full = !full;
    $("refFull").replaceChildren(glyph(full ? "shrinkPage" : "expandPage"));
    $("refFull").setAttribute("aria-label", full ? msg("恢复分栏") : msg("全屏预览"));
    o.layout.setRef(true, full);
  };
  $("refResume").onclick = () => {
    const ref = ticket?.ref;
    close(false);
    if (ref) o.resume(ref);
  };
  $("outputHint").onclick = () => void directory();
  document.addEventListener("keydown", (e) => {
    if (
      e.key === "Escape" &&
      !e.defaultPrevented &&
      !e.isComposing &&
      active &&
      !document.querySelector("dialog[open]") &&
      (full || pane.contains(document.activeElement))
    ) {
      if (returnTo) back();
      else if (mode === "code" && !backButton.hidden) codeIndex.back();
      else close();
    }
  });
  const bar = $("refDrag");
  let mirror = false;
  try {
    mirror = localStorage.getItem("pocket-preview-left") === "1";
  } catch {}
  function position() {
    shell.classList.toggle("preview-left", mirror);
    $("reversePanes").setAttribute("aria-checked", String(mirror));
    $("mirrorPanes").setAttribute("aria-pressed", String(mirror));
  }
  position();
  $("mirrorPanes").onclick = $("reversePanes").onclick = () => {
    o.layout.keep();
    mirror = !mirror;
    position();
    try {
      localStorage.setItem("pocket-preview-left", mirror ? "1" : "0");
    } catch {}
    o.layout.schedule();
  };
  function ratio(value: number) {
    const n = Math.max(32, Math.min(63, Math.round(value)));
    shell.style.setProperty("--preview-fraction", n + "%");
    shell.style.setProperty("--preview-scale", String(n / 100));
    try {
      localStorage.setItem("pocket-preview-ratio", String(n));
    } catch {}
    bar.setAttribute("aria-valuenow", String(n));
    $("ratioLabel").textContent = n + "%";
    o.layout.schedule();
  }
  try {
    const saved = Number(localStorage.getItem("pocket-preview-ratio"));
    if (saved >= 32 && saved <= 63) ratio(saved);
  } catch {}
  function adjust(change: number) {
    o.layout.keep();
    ratio(change ? Number(bar.getAttribute("aria-valuenow")) + change : 46);
  }
  $("splitCycle").onclick = () => {
    const n = Number(bar.getAttribute("aria-valuenow"));
    ratio(n === 46 ? 50 : n === 50 ? 60 : n === 60 ? 40 : 46);
  };
  $("ratioLabel").textContent = bar.getAttribute("aria-valuenow") + "%";
  bar.ondblclick = () => adjust(0);
  bar.onkeydown = (e) => {
    const n = Number(bar.getAttribute("aria-valuenow"));
    if (["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"].includes(e.key)) {
      e.preventDefault();
      const sign =
        mirror && shell.classList.contains("dual") && e.key !== "ArrowDown" && e.key !== "ArrowUp" ? -1 : 1;
      ratio(n + sign * (["ArrowUp", "ArrowRight"].includes(e.key) ? -4 : 4));
    }
    if (e.key === "Home") ratio(46);
  };
  bar.onpointerdown = (e) => {
    bar.setPointerCapture(e.pointerId);
    o.layout.keep();
  };
  bar.onpointermove = (e) => {
    if (!bar.hasPointerCapture(e.pointerId)) return;
    const frame = pane.getBoundingClientRect(),
      chat = $("workspace").getBoundingClientRect();
    ratio(
      shell.classList.contains("peek")
        ? (100 * (e.clientY - frame.top)) / (chat.bottom - frame.top)
        : mirror
          ? (100 * (e.clientX - frame.left)) / (chat.right - frame.left)
          : (100 * (frame.right - e.clientX)) / (frame.right - chat.left),
    );
  };
  return {
    update,
    toggle,
    adjust,
    codes,
    collection,
    diagramRow() {
      if (!valid(generation) || ticket) return;
      if (mode === "reply") return clip;
      if (mode === "code" || mode === "artifact") return origin;
    },
    clearResults() {
      if (returnTo || album || (mode === "reply" && clip?.more) || mode === "code") close(false);
      if (clip?.more) clip = part = undefined;
    },
    pinLatest: latest,
    hide: () => close(),
    task,
    files: () => void directory(),
    file: (item: Delivery, f?: File) => {
      ticket = undefined;
      full = false;
      void receive(item, f);
    },
    review,
    holds: (id: string) => (active && owner === id) || review.holds(id),
    switchTo(oldId: string, newId: string) {
      if (oldId !== newId) {
        review.close();
        close(false);
      }
    },
    clearFor(id: string) {
      if (id === owner) close(false);
    },
    pin(row: Row, code?: string, lang?: string) {
      if (o.rows().some((r) => r.id === row.id)) display(row, code, lang);
    },
  };
}
