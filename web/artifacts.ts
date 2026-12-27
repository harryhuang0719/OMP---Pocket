import { collectResults, type Result, type ResultKind, type OutputFiles } from "./artifact-model.ts";
import { el, glyph, hhmm, type Row } from "./render.ts";
import { units } from "./downloads.ts";
import { msg, isEnglish, uiLocale } from "./locale.ts";
import type { ReplyButton } from "./long-replies.ts";

type Filter = ResultKind | "all";
export type ResultPlace = { filter: Filter; query: string; limit: number; top: number };
export type ResultList = {
  place: () => ResultPlace;
  update: (files?: OutputFiles | null) => void;
};
const pageSize = 32;
const icons = { diagram: "photo", table: "list", code: "shellIcon", file: "documents" };
export function artifactList(o: {
  root: HTMLElement;
  scroll: HTMLElement;
  rows: () => Row[];
  open: (result: Result, place: ResultPlace) => void;
  more: () => boolean;
  earlier: () => Promise<void>;
  continuation: ReplyButton;
  restore?: ResultPlace;
  query?: string;
  files: boolean;
}): ResultList {
  const labels = {
    all: msg("全部"),
    diagram: msg("图表"),
    table: msg("表格"),
    code: msg("代码"),
    file: msg("文件"),
  };
  const tabs = el("div", "result-filters"),
    search = el("input", "result-search"),
    note = el("p", "result-note"),
    list = el("div", "result-items"),
    more = el("button", "result-more", msg("显示更多成果")),
    earlier = el("button", "result-more", msg("加载更早的记录"));
  let filter = o.restore?.filter ?? "all",
    limit = o.restore?.limit ?? pageSize;
  let files: OutputFiles | undefined,
    fileError = false;
  const pending = el("details", "result-pending");
  const summary = el("summary", "");
  const unexpanded = el("div", "");
  pending.append(summary, unexpanded);
  let rows = o.rows(),
    results = collectResults(rows, files);
  function indexPreviews() {
    const previews = rows.filter((r) => r.more && r.text.length < r.more.total);
    pending.hidden = !previews.length;
    summary.textContent = isEnglish()
      ? `Load full replies (${previews.length})`
      : `加载长回复全文（${previews.length}）`;
    const show = () => {
      unexpanded.replaceChildren();
      if (!pending.open || !pending.isConnected) return;
      for (let i = previews.length - 1; i >= 0; i--) {
        const row = previews[i];
        unexpanded.append(
          el("p", "", hhmm(row.at) + " · " + row.text.slice(0, 90).replace(/\s+/g, " ")),
          o.continuation(row),
        );
      }
    };
    pending.ontoggle = show;
    show();
  }
  const day = new Intl.DateTimeFormat(uiLocale(), { month: "short", day: "numeric" });
  const buttons = new Map<Filter, HTMLButtonElement>();
  const place = (): ResultPlace => ({ filter, query: search.value, limit, top: o.scroll.scrollTop });
  function draw() {
    const query = search.value.trim().toLowerCase();
    const counts = { all: 0, diagram: 0, table: 0, code: 0, file: 0 };
    const items = document.createDocumentFragment();
    let shown = 0;
    for (const result of results) {
      const { kind, from, title, at } = result;
      if (
        query &&
        !title.toLowerCase().includes(query) &&
        !from?.prompt.toLowerCase().includes(query) &&
        !(kind !== "file" && result.text.toLowerCase().includes(query))
      )
        continue;
      counts.all++;
      counts[kind]++;
      if (filter !== "all" && filter !== kind) continue;
      if (shown++ >= limit) continue;
      const button = el("button", "preview-entry result-item");
      button.type = "button";
      button.dataset.kind = kind;
      const detail = el("span", "");
      const titleLine = el("strong", "", title);
      const origin = from?.turn
        ? isEnglish()
          ? "Turn " + from.turn
          : "第 " + from.turn + " 轮"
        : kind === "file"
          ? result.file.folder
          : msg("OMP 回复");
      const meta = [labels[kind], origin, day.format(at) + " " + hhmm(at)];
      if (kind === "file") meta.push(units(result.file.size));
      detail.append(titleLine, el("small", "", meta.filter(Boolean).join(" · ")));
      if (from?.prompt) detail.append(el("span", "result-prompt", from.prompt));
      button.append(glyph(icons[kind]), detail, glyph("right"));
      button.onclick = () => o.open(result, place());
      items.append(button);
    }
    for (const [kind, button] of buttons) {
      button.setAttribute("aria-pressed", String(filter === kind));
      button.lastElementChild!.textContent = String(counts[kind]);
    }
    const hints = [];
    if (o.files && !files) hints.push(fileError ? msg("文件列表未载入，点刷新重试。") : msg("正在读取成果…"));
    if (!shown && (filter !== "file" || files))
      hints.push(query ? msg("没有匹配的成果。") : msg("当前范围内暂无此类成果。"));
    if (shown && filter !== "file") hints.push(msg("仅统计已加载的回复，轮次从当前范围起算。"));
    note.textContent = hints.join(" ");
    note.hidden = !note.textContent;
    list.replaceChildren(items);
    more.hidden = shown <= limit;
    earlier.hidden = !o.more();
  }
  function reset() {
    limit = pageSize;
    o.scroll.scrollTop = 0;
    draw();
  }
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", msg("筛选会话成果"));
  for (const kind of Object.keys(labels) as Filter[]) {
    if (kind === "file" && !o.files) continue;
    const button = el("button", "", labels[kind]);
    button.type = "button";
    button.dataset.kind = kind;
    button.append(el("small", ""));
    button.onclick = () => {
      filter = kind;
      reset();
    };
    tabs.append(button);
    buttons.set(kind, button);
  }
  search.type = "search";
  search.autocomplete = "off";
  search.maxLength = 100;
  search.placeholder = msg("搜索提问、内容或文件名");
  search.setAttribute("aria-label", search.placeholder);
  search.value = o.restore?.query ?? o.query?.slice(0, 100) ?? "";
  search.oninput = reset;
  search.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      search.blur();
    }
  };
  more.type = earlier.type = "button";
  more.onclick = () => {
    limit += pageSize;
    draw();
  };
  earlier.onclick = async () => {
    earlier.disabled = true;
    try {
      await o.earlier();
    } finally {
      earlier.disabled = false;
      earlier.hidden = !o.more();
    }
  };
  const root = el("section", "result-library");
  indexPreviews();
  root.append(search, tabs, pending, note, list, more, earlier);
  o.root.append(root);
  draw();
  if (o.restore) o.scroll.scrollTop = o.restore.top;
  return {
    place,
    update(next?: OutputFiles | null) {
      const top = o.scroll.scrollTop;
      if (next !== undefined) {
        files = next ?? undefined;
        fileError = next === null;
      }
      if (next === undefined) {
        rows = o.rows();
        indexPreviews();
      }
      results = collectResults(rows, files);
      draw();
      o.scroll.scrollTop =
        next !== undefined &&
        o.restore &&
        !top &&
        search.value === o.restore.query &&
        filter === o.restore.filter
          ? o.restore.top
          : top;
    },
  };
}
