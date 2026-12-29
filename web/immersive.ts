import { msg } from "./locale.ts";
import { turnsFor } from "./outline.ts";
import type { ReplyButton } from "./long-replies.ts";
import { $, copy, el, formatText, glyph, hhmm, toast, type Row } from "./render.ts";

type Reading = { reply: Row; prompt: string; index: number; count: number };

// turnsFor applies skillEcho to prompts and excludes tools, output and blank replies.
// Turns are newest first, but replies within each turn are already chronological.
function locate(rows: Row[], target?: Row, step = 0) {
  const turns = turnsFor(rows).reverse();
  let count = 0,
    index = -1;
  for (const { replies } of turns) {
    if (target && index < 0) {
      const match = replies.findIndex(
        (r) =>
          r.id === target.id &&
          (r.text === target.text ||
            (r.more &&
              target.more &&
              r.at === target.at &&
              r.more.total === target.more.total &&
              r.text.slice(0, r.more.offset) === target.text.slice(0, target.more.offset))),
      );
      if (match >= 0) index = count + match;
    }
    count += replies.length;
  }
  if (!target) index = count - 1;
  if (index < 0) return;
  index = Math.max(0, Math.min(count - 1, index + step));
  let offset = index;
  for (const { prompt, replies } of turns) {
    if (offset < replies.length) return { reply: replies[offset], prompt: prompt?.text ?? "", index, count };
    offset -= replies.length;
  }
}

function control(id: string, label: string, icon: string, run: () => void) {
  const button = el("button", "");
  button.id = id;
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  if (icon) button.append(glyph(icon));
  button.onclick = run;
  return button;
}

export function immersive(o: {
  current: () => string;
  rows: () => Row[];
  more: ReplyButton;
  font: () => number;
  setFont: (n: number) => void;
  jump: (row: Row) => void;
  closeDiagram: () => void;
}) {
  let active: { sync: () => void; close: () => void } | undefined;

  function open(row?: Row) {
    if (active) return;
    const owner = o.current(),
      origin = row?.id;
    const initial = owner && locate(o.rows(), row);
    if (!initial) return toast(row ? msg("原消息已不在可读记录中。") : msg("暂无已完成的回复。"));

    const dialog = el("dialog", ""),
      head = el("div", "reader-head"),
      tools = el("div", "reader-tools"),
      scroll = el("div", ""),
      page = el("div", "reader-page"),
      context = el("details", "reader-context"),
      summary = el("summary", ""),
      question = el("div", ""),
      article = el("article", "text"),
      position = el("span", "reader-position"),
      feedback = el("div", ""),
      viewer = $<HTMLDialogElement>("diagramViewer");
    let reply: Row,
      nested = false;
    dialog.id = "immersive";
    dialog.setAttribute("aria-label", msg("沉浸阅读"));
    scroll.id = "immersiveScroll";
    scroll.tabIndex = 0;
    scroll.autofocus = true;
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", msg("OMP 回复"));
    feedback.id = "readerFeedback";
    feedback.setAttribute("role", "status");
    position.setAttribute("role", "status");
    summary.append(glyph("right"), msg("原问题"));
    context.append(summary, question);
    page.append(context, article);
    scroll.append(page);

    const smaller = control("readerSmaller", msg("缩小字号"), "minus", () => resize(o.font() - 1)),
      size = control("readerSize", msg("重置字号"), "", () => resize(12)),
      larger = control("readerLarger", msg("放大字号"), "plus", () => resize(o.font() + 1)),
      previous = control("readerPrev", msg("上一条回复"), "right", () => refresh(-1)),
      next = control("readerNext", msg("下一条回复"), "right", () => refresh(1)),
      original = control("readerCopy", msg("复制回复原文"), "copy", () => {
        if (refresh()) void copy(reply.text);
      }),
      jump = control("readerJump", msg("定位原文"), "returnIcon", () => {
        if (!refresh()) return;
        close();
        o.jump(reply);
        $("feed").focus({ preventScroll: true });
      });
    original.append(el("span", "", msg("复制回复")));
    jump.append(el("span", "", msg("定位原文")));
    const time = el("time", "");
    head.append(
      el("h2", "", msg("沉浸阅读")),
      time,
      smaller,
      size,
      larger,
      control("readerClose", msg("关闭"), "x", dismiss),
    );
    tools.append(previous, position, next, original, jump);
    dialog.append(head, scroll, tools, feedback);

    function fontControls() {
      const n = o.font();
      size.textContent = n + "px";
      size.setAttribute("aria-label", msg("当前 ") + n + msg(" 像素，点按恢复 12 像素"));
      smaller.disabled = n === 11;
      larger.disabled = n === 18;
    }
    function resize(n: number) {
      if (n < 11 || n > 18 || n === o.font()) return;
      // Preserve the block at the top, including the fraction already read in a long paragraph.
      const top = scroll.getBoundingClientRect().top;
      let block = scroll.scrollTop ? article.firstElementChild : null;
      while (block && block.getBoundingClientRect().bottom <= top) block = block.nextElementSibling;
      if (block && context.open && context.getBoundingClientRect().bottom > top) block = context;
      const before = block?.getBoundingClientRect();
      o.setFont(n);
      if ((n === 11 && document.activeElement === smaller) || (n === 18 && document.activeElement === larger))
        scroll.focus({ preventScroll: true });
      fontControls();
      if (block && before?.height) {
        const after = block.getBoundingClientRect();
        const fraction = Math.max(0, (top - before.top) / before.height);
        scroll.scrollTop += after.top - before.top + fraction * (after.height - before.height);
      }
    }
    function show(state: Reading) {
      const changed = reply?.id !== state.reply.id;
      const reflow = !changed && reply.text !== state.reply.text;
      reply = state.reply;
      if (changed || question.textContent !== state.prompt) {
        context.open = false;
        context.hidden = !state.prompt;
        question.textContent = state.prompt;
      }
      if (changed || reflow) {
        const top = changed ? 0 : scroll.scrollTop;
        feedback.textContent = "";
        article.replaceChildren();
        article.dataset.row = reply.id;
        const partial = !!reply.more && reply.text.length < reply.more.total;
        if (reply.more) article.append(o.more(reply));
        formatText(article, reply.text, undefined, partial, true);
        if (reply.more) article.append(o.more(reply));
        const label = partial ? msg("复制已加载部分") : msg("复制回复原文");
        original.title = label;
        original.setAttribute("aria-label", label);
        original.lastElementChild!.textContent = partial ? msg("复制预览") : msg("复制回复");
        time.textContent = hhmm(reply.at);
        scroll.scrollTop = top;
      }
      previous.disabled = state.index === 0;
      next.disabled = state.index === state.count - 1;
      const value = `${state.index + 1} / ${state.count}`;
      if (position.textContent !== value) position.textContent = value;
      if (changed && dialog.open) scroll.focus({ preventScroll: true });
    }
    function refresh(step = 0) {
      const state = dialog.open && owner === o.current() && locate(o.rows(), reply, step);
      if (!state) {
        close();
        return false;
      }
      show(state);
      return true;
    }
    function diagramClosed() {
      if (!viewer.open) nested = false;
    }
    scroll.addEventListener("click", (e) => {
      if ((e.target as Element).closest(".diagram-full")) nested = true;
    });
    viewer.addEventListener("close", diagramClosed);
    function close() {
      if (active?.close !== close) return;
      active = undefined;
      viewer.removeEventListener("close", diagramClosed);
      if (nested && viewer.open) o.closeDiagram();
      dialog.close();
      dialog.remove();
    }
    function dismiss() {
      close();
      // Touch activation need not focus the menu trigger. Don't scroll the feed to restore it.
      if (document.activeElement === document.body && owner === o.current()) {
        const trigger =
          origin &&
          $("entries").querySelector<HTMLElement>(`[data-row="${CSS.escape(origin)}"] .message-more`);
        (trigger || $("feed")).focus({ preventScroll: true });
      }
    }
    dialog.onclose = close;
    dialog.oncancel = (e) => {
      e.preventDefault();
      dismiss();
    };
    dialog.onkeydown = (e) => {
      e.stopPropagation();
      if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      if (e.key === "+" || e.key === "=") larger.click();
      else if (e.key === "-") smaller.click();
      else if (e.key === "0") size.click();
      else if (e.shiftKey || (e.target as Element).closest(".table-scroll, .codebox, summary")) return;
      else if (e.key === "ArrowLeft") previous.click();
      else if (e.key === "ArrowRight") next.click();
      else return;
      e.preventDefault();
    };
    active = { sync: () => refresh(), close };
    fontControls();
    show(initial);
    document.body.append(dialog);
    dialog.showModal();
  }
  return { open, sync: () => active?.sync(), close: () => active?.close() };
}
