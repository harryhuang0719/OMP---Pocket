import { $, el, glyph, hhmm, toast } from "./render.ts";
import { msg, quantity } from "./locale.ts";
import { readAnchor, restoreAnchor, type Anchor } from "./viewport.ts";
import { revealMatch } from "./history.ts";
import { excerpt, filterTurns, turnsFor, type Stop, type Turn } from "./outline.ts";
import type { Row } from "../src/transcript.ts";
import { quoteSelection, type QuoteAccess } from "./quote-selection.ts";

const pageSize = 32;
const highlightName = "pocket-hit";

// A long message can be many screens tall. Locate the text inside it, including
// words split across inline formatting. Never rewrite the actual transcript.
function textRange(line: HTMLElement, needle: string) {
  const root = line.querySelector<HTMLElement>(".reply-full") ?? line.querySelector<HTMLElement>(".text");
  if (!root || !needle) return;
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const parts: { node: Node; start: number }[] = [];
  let text = "";
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.parentElement?.closest("button, [hidden], .receipt")) continue;
    parts.push({ node: n, start: text.length });
    text += n.nodeValue;
  }
  const at = text.toLowerCase().indexOf(needle.toLowerCase()),
    end = at + needle.length;
  if (at < 0 || end > text.length) return;
  const first = parts.findLast((x) => x.start <= at),
    last = parts.findLast((x) => x.start < end);
  if (!first || !last) return;
  const range = document.createRange();
  range.setStart(first.node, at - first.start);
  range.setEnd(last.node, end - last.start);
  return range;
}

export function conversationNavigation(o: {
  quote: QuoteAccess;
  dismiss: () => void;
  rows: () => Row[];
  load: () => Promise<void>;
  unpin: () => void;
  keep: () => void;
  pin: () => void;
}) {
  const panel = $<HTMLDialogElement>("outlineSheet"),
    filter = $<HTMLInputElement>("outlineQuery"),
    list = $("outlineList"),
    more = $<HTMLButtonElement>("outlineMore"),
    earlier = $<HTMLButtonElement>("loadEarlier"),
    feed = $("feed"),
    back = $("readBack"),
    form = $("find"),
    query = $<HTMLInputElement>("query");
  let scope = "",
    matches: HTMLElement[] = [],
    hit = 0,
    origin: Anchor | undefined;
  let turns: Turn[] = [],
    limit = pageSize,
    fetching = false,
    generation = 0;
  const entry = (id: string) =>
    $("entries").querySelector<HTMLElement>('.line[data-row="' + CSS.escape(id) + '"]');

  const selection = quoteSelection({
    ...o.quote,
    rows: o.rows,
    redraw: () => draw(false, true),
    close: () => {
      closePanel();
      closeFind();
      forget();
    },
  });
  function forget() {
    origin = undefined;
    back.hidden = true;
  }
  function remember() {
    if (!origin && feed.scrollHeight > feed.clientHeight + 2) origin = readAnchor(feed);
  }
  let marked = 0;
  function mark(line: HTMLElement, term: string, scroll: boolean) {
    marked++;
    CSS.highlights?.delete(highlightName);
    let range = textRange(line, term);
    if (scroll && !range) {
      const source = Array.from(line.querySelectorAll<HTMLElement>("[data-diagram] pre[hidden]")).find(
        (pre) => pre.textContent?.toLowerCase().includes(term.toLowerCase()),
      );
      if (source) {
        source.closest(".codebox")?.querySelector<HTMLButtonElement>(".diagram-source")?.click();
        range = textRange(line, term);
      }
    }
    if (range && CSS.highlights && typeof Highlight !== "undefined")
      CSS.highlights.set(highlightName, new Highlight(range));
    if (!scroll || feed.scrollHeight <= feed.clientHeight + 1) return;
    const rect = range?.getClientRects()[0] ?? line.getBoundingClientRect();
    o.unpin();
    feed.scrollTop += rect.top - feed.getBoundingClientRect().top - Math.min(65, feed.clientHeight * 0.22);
    if (origin) back.hidden = false;
    o.keep();
  }
  function unmatch() {
    CSS.highlights?.delete(highlightName);
    for (const m of matches) m.classList.remove("matched", "selected");
    matches = [];
    hit = 0;
  }
  function closeFind() {
    form.hidden = true;
    $("findBtn").setAttribute("aria-expanded", "false");
    document.body.classList.remove("find-keyboard");
    unmatch();
    query.value = "";
    if (back.hidden) forget();
  }
  function selectHit(scroll = true) {
    $("hits").textContent = query.value.trim() ? (matches.length ? hit + 1 : 0) + "/" + matches.length : "";
    for (const k of ["prevHit", "nextHit"]) $<HTMLButtonElement>(k).disabled = !matches.length;
    const node = matches[hit];
    if (!node) return;
    if (scroll) {
      remember();
      revealMatch(node);
    }
    node.classList.add("selected");
    mark(node, query.value.trim(), scroll);
  }
  function locate(scroll: boolean) {
    const keep = scroll ? undefined : matches[hit]?.dataset.row;
    unmatch();
    const term = query.value.trim().toLowerCase();
    if (term) {
      for (const n of $("entries").querySelectorAll<HTMLElement>(".line[data-row]")) {
        if (!n.querySelector(".text")?.textContent?.toLowerCase().includes(term)) continue;
        n.classList.add("matched");
        matches.push(n);
      }
    }
    const same = keep ? matches.findIndex((m) => m.dataset.row === keep) : -1;
    hit = same < 0 ? Math.max(0, matches.length - 1) : same;
    selectHit(scroll);
  }
  function step(by: number) {
    if (!matches.length) return;
    matches[hit].classList.remove("selected");
    hit = (hit + by + matches.length) % matches.length;
    selectHit();
  }
  function find(text: string) {
    remember();
    o.dismiss();
    form.hidden = false;
    $("findBtn").setAttribute("aria-expanded", "true");
    query.value = text;
    query.focus({ preventScroll: true });
    locate(true);
  }
  function clearPanel() {
    generation++;
    selection.reset();
    filter.value = "";
    list.replaceChildren();
    turns = [];
    fetching = false;
    if (back.hidden && form.hidden) forget();
    $("outlineCount").textContent = "";
  }
  function closePanel() {
    panel.close();
    clearPanel();
  }
  function reset() {
    closePanel();
    closeFind();
    forget();
  }
  function go(id: string) {
    const target = entry(id);
    if (!target) return toast(msg("该内容已不在当前可见记录中"));
    const term = filter.value.trim();
    const saved = origin;
    closePanel();
    closeFind();
    origin = saved;
    remember();
    revealMatch(target);
    mark(target, term, true);
    target.classList.add("located");
    const revision = marked;
    window.setTimeout(() => {
      target.classList.remove("located");
      if (form.hidden && revision === marked) CSS.highlights?.delete(highlightName);
    }, 1500);
    feed.focus({ preventScroll: true });
  }
  function stopButton(row: Stop, term: string, showTime = true) {
    const reply = row.role === "assistant";
    const button = el("button", reply ? "outline-answer" : "outline-question");
    button.type = "button";
    button.dataset.target = row.id;
    const label = el("span", "outline-text");
    const part = excerpt(row.text, term, reply);
    label.append(part.before);
    if (part.hit) label.append(el("mark", "", part.hit));
    label.append(part.after);
    const time = el("time", "", hhmm(row.at));
    time.dateTime = new Date(row.at).toISOString();
    button.setAttribute(
      "aria-label",
      (reply ? msg("回复") : msg("提问")) + " · " + time.textContent + " · " + label.textContent,
    );
    button.append(glyph(reply ? "newline" : "prompt"), label);
    if (showTime) button.append(time);
    selection.bind(button, row, () => go(row.id));
    return button;
  }
  function draw(resetScroll = false, track = false) {
    if (!panel.open) return;
    const term = filter.value.trim();
    const results = filterTurns(turns, term);
    selection.paint(quantity(results.length, " 轮"));
    const fragment = document.createDocumentFragment();
    const focus = list.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.target
      : undefined;
    const y = resetScroll ? 0 : list.scrollTop;
    const edge = list.getBoundingClientRect().top;
    const at =
      track && y > 0
        ? Array.from(list.querySelectorAll<HTMLButtonElement>("button[data-target]")).find(
            (n) => n.getBoundingClientRect().bottom > edge + 1,
          )
        : undefined;
    const top = at?.getBoundingClientRect().top;

    $("outlineErase").hidden = !term;
    if (!results.length) {
      fragment.append(
        el(
          "li",
          "outline-empty",
          term ? msg("已加载的问答中没有匹配项。") : msg("这里会列出本次对话的提问和回复。"),
        ),
      );
    }
    for (const t of results.slice(0, limit)) {
      const pair = el("li", "outline-pair");
      if (t.prompt) pair.append(stopButton(t.prompt, term));
      for (const reply of t.replies) pair.append(stopButton(reply, term, !t.prompt));
      fragment.append(pair);
    }
    list.replaceChildren(fragment);
    list.scrollTop = y;
    if (at && top !== undefined) {
      const anchor = list.querySelector<HTMLElement>(
        '[data-target="' + CSS.escape(at.dataset.target!) + '"]',
      );
      if (anchor) list.scrollTop += anchor.getBoundingClientRect().top - top;
    }
    if (focus)
      list
        .querySelector<HTMLElement>('[data-target="' + CSS.escape(focus) + '"]')
        ?.focus({ preventScroll: true });
    const local = results.length > limit;
    more.hidden = !local && earlier.hidden;
    more.disabled = fetching || (!local && earlier.disabled);
    more.textContent = local ? msg("显示更多问答") : earlier.textContent;
  }
  function outline(value = "", selectionRequest?: { id?: string }) {
    remember();
    o.dismiss();
    if (!form.hidden) query.blur();
    filter.value = value;
    limit = pageSize;
    turns = turnsFor(o.rows());
    if (selectionRequest) selection.begin(selectionRequest.id);
    const startSelection = selectionRequest?.id;
    if (startSelection) {
      const initial = turns.findIndex(
        (t) => t.prompt?.id === startSelection || t.replies.some((r) => r.id === startSelection),
      );
      if (initial >= limit) limit = initial + 1;
    }
    panel.showModal();
    draw(true);
    if (startSelection)
      list
        .querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
        ?.scrollIntoView({ block: "nearest" });
    $("outlineClose").focus({ preventScroll: true });
  }

  more.onclick = async () => {
    const ticket = generation,
      queryAtClick = filter.value;
    const oldCount = list.querySelectorAll(".outline-pair").length;
    if (limit >= filterTurns(turns, filter.value).length) {
      fetching = true;
      more.disabled = true;
      more.textContent = msg("读取中…");
      await o.load();
      if (!panel.open || ticket !== generation) return;
      fetching = false;
    }
    if (filter.value === queryAtClick) limit += pageSize;
    draw();
    // The button stays pinned below the list. Reveal the first new turn
    // instead of requiring another swipe through the existing items.
    if (oldCount && filter.value === queryAtClick) {
      list.querySelectorAll(".outline-pair")[oldCount]?.scrollIntoView({ block: "nearest" });
    }
  };
  filter.oninput = () => {
    limit = pageSize;
    draw(true);
  };
  filter.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      (list.querySelector<HTMLButtonElement>("button:has(mark)") ?? list.querySelector("button"))?.click();
    }
  };
  $("outlineErase").onclick = () => {
    filter.value = "";
    limit = pageSize;
    draw(true);
    filter.focus({ preventScroll: true });
  };
  $("outlineClose").onclick = closePanel;
  panel.oncancel = (e) => {
    e.preventDefault();
    if (!selection.cancel()) closePanel();
  };
  panel.addEventListener("close", () => {
    if (!panel.open) clearPanel();
  });
  $("outlineFromFind").onclick = () => outline(query.value);
  $("outlineFromFind").onpointerdown = (e) => e.preventDefault();
  back.onclick = () => {
    const saved = origin;
    closeFind();
    forget();
    if (!saved || !entry(saved.id)) return;
    o.unpin();
    restoreAnchor(feed, saved);
    o.keep();
    feed.focus({ preventScroll: true });
  };
  $("findBtn").onclick = () => (form.hidden ? find("") : closeFind());
  $("input").addEventListener("focus", () => {
    if (!form.hidden && !query.value.trim()) closeFind();
  });
  query.addEventListener("blur", () =>
    requestAnimationFrame(() => {
      if (!panel.open && !query.value.trim() && !form.contains(document.activeElement)) closeFind();
    }),
  );
  $("closeFind").onclick = closeFind;
  query.oninput = () => locate(true);
  form.onsubmit = (e) => {
    e.preventDefault();
    step(1);
  };
  $("prevHit").onclick = () => step(-1);
  $("jump").onclick = () => {
    forget();
    o.pin();
  };

  function sync(next: string, changed: boolean, rows: Row[]) {
    if (next !== scope) {
      reset();
      scope = next;
    }
    if (!changed) return;
    if (origin && !entry(origin.id)) forget();
    if (!form.hidden) locate(false);
    if (panel.open) {
      turns = turnsFor(rows);
      draw(false, true);
    }
  }
  return { sync, reset, find, closeFind, outline };
}
