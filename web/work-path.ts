import type { InboxMode } from "./inbox.ts";
import type { HostBoard, DashboardItem } from "../src/work-items.ts";
import type { HubIndex } from "../src/project-hub.ts";
import type { Auxiliary } from "./center.ts";
import type { Room, Catalog } from "./ui.ts";
import type { HubPlace } from "./hub.ts";
import { el, glyph, $, toast } from "./render.ts";
import { isEnglish } from "./locale.ts";
import { beginRound, inProject, remaining, matchesPoint, visitKey, type Visit } from "./round-model.ts";

const t = (zh: string, en: string) => (isEnglish() ? en : zh);
export type ListPlace = {
  tab: "home" | "sessions" | "files" | "hub";
  origin?: string;
  phase: "all" | "actions" | "live" | "past";
  query: string;
  project?: HubPlace;
  expanded: string[];
};
type Position = { top: number; anchors: { key: string; offset: number }[] };
type InboxPlace = { tab: "inbox"; mode: InboxMode; group?: string; project?: never };
export type ReturnPlace = (ListPlace | InboxPlace) & { position: Position };
type Trip = { place: ReturnPlace; scope: string; room: string; steps: Visit[]; inFlight: boolean };
type Options = {
  demo: boolean;
  rooms: () => Room[];
  current: () => Room | undefined;
  catalog: () => Catalog;
  offline: () => boolean;
  ask: (q: Auxiliary, signal?: AbortSignal) => Promise<any>;
  items: () => DashboardItem[];
  projectAllowed: () => boolean;
  step: (i: DashboardItem) => void;
  resume: (place: ReturnPlace) => void;
  origin: () => ListPlace | undefined;
  label: (place: ReturnPlace) => string;
  prepare: (question?: string) => boolean;
  canNavigate: () => boolean;
  layout: () => void;
  root: HTMLElement;
  main: HTMLElement;
};

function scroller(main: HTMLElement, project: boolean) {
  if (!project) return main;
  const body = main.querySelector<HTMLElement>(".hub-body");
  if (!body) return;
  return getComputedStyle(body).overflowY === "visible" ? (body.parentElement ?? undefined) : body;
}
const originRows = "[data-path-row],.jobEntry[data-room],.jobEntry[data-ticket]";
const slot = (row: HTMLElement) =>
  row.dataset.pathRow ?? (row.dataset.ticket ? "t:" + row.dataset.ticket : "r:" + row.dataset.room);
function capture(region: HTMLElement, entry: HTMLElement): Position {
  const all = Array.from(region.querySelectorAll<HTMLElement>(originRows));
  const at = all.indexOf(entry),
    top = region.getBoundingClientRect().top;
  // If the row leaves this filter, keep a neighbouring row at its previous
  // offset instead of jumping to the top or following it into another section.
  const anchors = [0, 1, -1, 2, -2, 3, -3].flatMap((delta) => {
    const node = all[at + delta];
    return node ? [{ key: slot(node), offset: node.getBoundingClientRect().top - top }] : [];
  });
  return { top: region.scrollTop, anchors };
}

export function workPath(o: Options) {
  const rows = new WeakMap<HTMLElement, DashboardItem>();
  let trip: Trip | undefined, restoring: ReturnPlace | undefined;
  let arrival: { visit: Trip; previous: string; key: string } | undefined;
  let revision = 0,
    lastPaint = "";
  let check: AbortController | undefined;
  let nextAt = 0,
    frame = 0,
    settle = 0;
  const question = $<HTMLDialogElement>("questionDialog");
  function scope() {
    const c = o.catalog().client;
    return !o.offline() && c?.control ? JSON.stringify([c.id, c.epoch]) : "";
  }
  function usable(s: Trip) {
    return (
      trip === s &&
      !!s.scope &&
      s.scope === scope() &&
      (o.current()?.id ?? "") === s.room &&
      (s.place.tab !== "hub" || o.projectAllowed())
    );
  }
  const regions = [panel("session"), panel("preview"), panel("question")];
  $("sessionHeader").after(regions[0].bar);
  $("reference").querySelector(".refhead")!.after(regions[1].bar);
  question.querySelector(".rcHead")!.prepend(regions[2].bar);
  function panel(place: "session" | "preview" | "question") {
    const bar = el("nav", "work-path path-" + place);
    const previous = el("button", "path-return"),
      label = el("span", "path-name"),
      advance = el("button", "path-next"),
      text = el("span", ""),
      count = el("span", "path-count"),
      end = el("button", "path-end"),
      context = el("span", "path-caption");
    bar.hidden = true;
    previous.type = advance.type = end.type = "button";
    previous.dataset.return = "";
    advance.dataset.step = "";
    const left = el("span", "path-label");
    left.append(label, context);
    previous.append(glyph("leftArrow"), left);
    advance.append(text, count, glyph("right"));
    end.append(glyph("x"));
    previous.onclick = back;
    advance.onclick = () => void next();
    end.onclick = cancel;
    bar.append(previous, advance);
    if (place !== "question") bar.append(end);
    return { bar, previous, label, advance, count, text, context, end, place };
  }
  function paint() {
    const s = trip;
    if (s && !usable(s)) {
      check?.abort();
      trip = undefined;
    }
    const current = trip;
    const list = current && (current.steps.length || question.open) ? o.items() : [];
    const n = current?.steps.length ? remaining(current.steps, list, o.rooms()).length : 0;
    const name = current ? o.label(current.place) : "";
    const questionName =
      current && question.open ? (list.find((i) => i.id === current.room)?.title ?? "") : "";
    const blocked = question.open && question.getAttribute("aria-busy") === "true";
    // A streaming reply can trigger several syncs per second. Keep open
    // controls and the accessibility tree stable while nothing changed.
    const key = current
      ? JSON.stringify([
          name,
          questionName,
          $("questionType").textContent,
          n,
          blocked,
          current.inFlight,
          isEnglish(),
        ])
      : "";
    if (lastPaint === key) return;
    lastPaint = key;
    for (const { bar, previous, label, advance, count, text, context, end, place } of regions) {
      const open = !!current;
      bar.hidden = !open;
      const isQuestion = place === "question";
      if (!open) {
        label.textContent = context.textContent = count.textContent = "";
        for (const el of [previous, advance]) {
          el.removeAttribute("title");
          el.removeAttribute("aria-label");
        }
        continue;
      }
      bar.setAttribute("aria-label", t("返回和继续处理", "Return and continue"));
      const caption = isQuestion ? questionName : "";
      label.textContent = caption || name;
      context.textContent = caption ? name + " · " + $("questionType").textContent : "";
      context.hidden = !caption;
      previous.title = t("返回", "Return to ") + name;
      previous.setAttribute("aria-label", previous.title + (caption ? " · " + caption : ""));
      previous.disabled = blocked;
      count.textContent = String(n);
      text.textContent = current.inFlight ? t("核对中", "Checking") : t("下一项", "Next");
      advance.hidden = !n && !current.inFlight;
      advance.disabled = blocked || current.inFlight;
      advance.setAttribute("aria-busy", String(current.inFlight));
      advance.title =
        (isQuestion
          ? t("查看下一项，不提交本题", "Open the next item without submitting this answer")
          : t("查看下一项", "Open next item")) + t("，剩余 " + n + " 项", ", " + n + " left");
      advance.setAttribute("aria-label", advance.title);
      end.title = t("收起返回栏", "Dismiss return bar");
      end.setAttribute("aria-label", end.title);
    }
  }
  const observer = new MutationObserver(() => {
    if (trip) paint();
  });
  observer.observe(question, { attributes: true, attributeFilter: ["open", "aria-busy"] });
  observer.observe($("questionType"), { childList: true });
  function stopRestore() {
    restoring = undefined;
    cancelAnimationFrame(frame);
    clearTimeout(settle);
  }
  function cancel() {
    revision++;
    arrival = undefined;
    stopRestore();
    const visible = !!lastPaint;
    check?.abort();
    trip = undefined;
    if (visible) {
      paint();
      o.layout();
    }
  }
  // A confirmed launch may reply before the room arrives in the next
  // sync. Bind only the exact selected room, never a title or recent row.
  function launch(key: string, project?: string) {
    const source = o.origin(),
      seat = scope();
    const region = scroller(o.main, true);
    if (!source?.project || !seat || !region || (project && project !== source.project.id)) return;
    const row = key
      ? Array.from(region.querySelectorAll<HTMLElement>("[data-hub-record]")).find(
          (b) => b.dataset.hubRecord === key,
        )
      : undefined;
    if (key && !row) return;
    const place = {
      ...source,
      position: row ? capture(region, row) : { top: region.scrollTop, anchors: [] },
    };
    const version = ++revision,
      previous = o.current()?.id ?? "";
    return (room: string) => {
      if (!room || version !== revision || scope() !== seat || !o.root.hidden || !o.projectAllowed()) return;
      arrival = { previous, key, visit: { place, scope: seat, room, steps: [], inFlight: false } };
      sync();
    };
  }
  function sync() {
    if (arrival) {
      const { visit, key, previous } = arrival;
      const current = o.current();
      if (scope() !== visit.scope || !o.root.hidden || !o.projectAllowed()) arrival = undefined;
      else if (current?.id === visit.room) {
        arrival = undefined;
        if (!key || current.info?.macKey === key) {
          trip = visit;
          paint();
          o.layout();
        }
      } else if ((current?.id ?? "") !== previous) arrival = undefined;
    }
    if (trip) paint();
    if (restoring && (!scope() || (restoring.project && !o.projectAllowed()))) stopRestore();
  }
  function register(button: HTMLElement, i: DashboardItem) {
    button.dataset.pathRow = visitKey(i) + ":" + i.state;
    rows.set(button, i);
  }
  function openInbox(button: HTMLElement, mode: InboxMode, go: () => void) {
    const seat = scope(),
      area = $("centerContent");
    if (!seat || !button.isConnected || !area.contains(button)) return go();
    const group = mode === "projects" ? button.dataset.inboxProject : undefined;
    const byKey = new Map(o.items().map((i) => [visitKey(i), i]));
    const item = byKey.get(slot(button));
    if (!item) return go();
    const list = Array.from(area.querySelectorAll<HTMLElement>(originRows))
      .filter(
        (row) =>
          row.clientHeight > 0 && (mode !== "projects" || (!!group && row.dataset.inboxProject === group)),
      )
      .flatMap((row) => byKey.get(slot(row)) ?? []);
    attach({ tab: "inbox", mode, group, position: capture(area, button) }, list, item, seat, go);
  }
  function start(button: HTMLElement, item: DashboardItem, go: () => void) {
    const source = o.origin(),
      seat = scope();
    if (!source || !seat || item.state === "saved" || !button.isConnected) return go();
    const area = scroller(o.main, !!source.project);
    if (!area) return go();
    const list = Array.from(area.querySelectorAll<HTMLElement>("[data-path-row]")).flatMap(
      (b) => rows.get(b) ?? [],
    );
    attach({ ...source, position: capture(area, button) }, list, item, seat, go);
  }
  function attach(
    place: ReturnPlace,
    list: DashboardItem[],
    item: DashboardItem,
    seat: string,
    go: () => void,
  ) {
    const supported =
      o.demo ||
      ((o.catalog().version ?? 0) >= 20 && (place.tab !== "inbox" || !place.group || o.projectAllowed()));
    const steps = supported ? beginRound(list, item, o.rooms()) : [];
    stopRestore();
    trip = undefined;
    go();
    if (scope() !== seat || !o.root.hidden) return cancel();
    trip = { steps, scope: seat, room: o.current()?.id ?? "", inFlight: false, place };
    nextAt = 0;
    paint();
    o.layout();
  }
  function back() {
    const s = trip;
    if (!s || !usable(s)) return cancel();
    if (!o.canNavigate()) return;
    if (!o.prepare(question.open ? o.current()?.question?.id : undefined)) return;
    cancel();
    o.resume(s.place);
  }

  function available() {
    return !!trip && usable(trip);
  }
  function canAdvance() {
    return !!trip && usable(trip) && remaining(trip.steps, o.items(), o.rooms()).length > 0;
  }
  async function next() {
    const s = trip;
    if (!s || !usable(s)) return cancel();
    if (s.inFlight || performance.now() < nextAt || document.hidden || !o.canNavigate()) return;
    const prompt = question.open ? o.current()?.question?.id : undefined;
    const pending = new AbortController(),
      signal = pending.signal;
    const same = () =>
      !signal.aborted &&
      usable(s) &&
      !document.hidden &&
      !document.querySelector("dialog[open]:not(#questionDialog)") &&
      (question.open ? o.current()?.question?.id : undefined) === prompt;
    if (!same()) return;
    // If the user resumes editing or goes elsewhere while the network is
    // slow, a late reply must not pull them out of the current conversation.
    check = pending;
    const interrupt = (e: Event) => {
      if (e.target instanceof Element && e.target.closest(".path-next")) return;
      pending.abort();
    };
    for (const name of ["pointerdown", "input", "keydown", "compositionstart", "visibilitychange"])
      document.addEventListener(name, interrupt, { capture: true, signal });
    s.inFlight = true;
    paint();
    try {
      const project = s.place.tab === "inbox" ? s.place.group : s.place.project?.id;
      const epoch = o.catalog().client?.epoch ?? 0;
      const index = project ? ((await o.ask({ op: "projectHub", epoch }, signal)) as HubIndex) : undefined;
      if (!same()) return;
      if (project && !index?.projects?.some((p) => p.available && p.id === project)) {
        cancel();
        return toast(t("项目已变化，请重新选择。", "Project changed. Choose it again."));
      }
      // Recheck only the originating host. Never load a peer, reopen a
      // saved session, or issue an answer, approval, or queue operation.
      const board = o.demo ? undefined : ((await o.ask({ op: "board" }, signal)) as HostBoard);
      if (!same()) return;
      if (!o.demo && !board?.host?.control) return cancel();
      const rooms = o.rooms(),
        candidates = remaining(s.steps, o.items(), rooms);
      const target = candidates.find(
        ({ point }) =>
          (!project || (index && inProject(project, index, point.ref, o.demo))) &&
          (!board || board.items.some((item) => matchesPoint(point, item, rooms))),
      );
      if (!target) {
        s.steps = [];
        toast(t("其余事项已变化，请返回列表查看。", "Other items changed. Return to the list to refresh."));
        return;
      }
      if (!o.prepare(prompt)) return;
      if (!usable(s)) return;
      const steps = s.steps.slice(s.steps.indexOf(target.point) + 1);
      trip = undefined;
      nextAt = performance.now() + 550;
      o.step(target.item);
      const room = o.current()?.id ?? "";
      if (scope() === s.scope && o.root.hidden) trip = { ...s, steps, room, inFlight: false };
      paint();
      o.layout();
    } catch {
      if (same()) toast(t("暂时无法核对待办，稍后再试。", "Could not check remaining items. Try again."));
    } finally {
      pending.abort();
      if (check === pending) check = undefined;
      if (trip === s) {
        s.inFlight = false;
        paint();
      }
    }
  }
  function restore(place: ReturnPlace) {
    stopRestore();
    restoring = place;
    settle = window.setTimeout(stopRestore, 4800);
  }
  function align() {
    if (!restoring) return;
    const place = restoring;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const inbox = place.tab === "inbox";
      if (restoring !== place || (inbox ? !$<HTMLDialogElement>("center").open : o.root.hidden)) return;
      const region = inbox ? $("centerContent") : scroller(o.main, !!place.project);
      if (!region || region.clientHeight === 0) return;
      const nodes = new Map(
        Array.from(region.querySelectorAll<HTMLElement>(originRows)).map((el) => [slot(el), el]),
      );
      if (!nodes.size) return;
      region.scrollTop = place.position.top;
      for (const { key, offset } of place.position.anchors) {
        const node = nodes.get(key);
        if (!node || !node.clientHeight) continue;
        region.scrollTop += node.getBoundingClientRect().top - region.getBoundingClientRect().top - offset;
        if (document.activeElement === $("stationTitle")) node.focus({ preventScroll: true });
        break;
      }
    });
  }
  // A live refresh may change headings or remove an answered row. Give
  // the first layout time to settle but never fight a finger or a keyboard.
  for (const event of ["pointerdown", "wheel", "keydown", "touchstart", "input"])
    for (const root of [o.root, $("center")])
      root.addEventListener(event, stopRestore, { passive: true, capture: true });
  const resize = new ResizeObserver(align);
  resize.observe(o.main);
  resize.observe($("centerContent"));
  return {
    start,
    openInbox,
    register,
    launch,
    cancel,
    sync,
    back,
    next,
    restore,
    align,
    available,
    canAdvance,
    stopRestore,
  };
}
