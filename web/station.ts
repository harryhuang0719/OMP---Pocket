import { workPath, type ListPlace, type ReturnPlace } from "./work-path.ts";
import { projectHub, type HubPanel, type HubTarget } from "./hub.ts";
import { historyList } from "./task-history.ts";
import { cooperation } from "./team.ts";
import { version } from "../package.json";
import { activeSite, jumpSite, peers, siteName, type Landing } from "./sites.ts";
import { readBoard } from "./connections.ts";
import type { Checkpoint, HostBoard, DashboardItem, RecoveryPage, WorkState } from "../src/work-items.ts";
import type { InboxHints } from "../src/shared.ts";
import { roomRef, displayTitle } from "../src/shared.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Auxiliary } from "./center.ts";
import { el, glyph, toast, $ } from "./render.ts";
import { isEnglish, msg, onLanguageChange, uiLocale } from "./locale.ts";
import { approvalLine, asks, ran, stateWord, waited, whyLine, workLine } from "./brief.ts";
import { waiting } from "./hub-model.ts";
import {
  answerAt,
  askingTicket,
  codexGroup,
  seenWord,
  unreadableLine,
  waitingIcon,
  waitingWords,
} from "./inbox.ts";
import type { WaitingItem } from "../src/waiting-types.ts";
import type { seenRows } from "./alerts.ts";

type Tab = "hub" | "team" | "home" | "sessions" | "files" | "settings" | "hosts" | "work" | "new";
type Phase = "all" | "actions" | "live" | "past";
type Machine = {
  site: string;
  board?: HostBoard;
  status: "loading" | "online" | "login" | "offline";
  seen?: number;
};
type Entry = { host: Machine; item: DashboardItem };
const t = (zh: string, en: string) => (isEnglish() ? en : zh);
const recent = (v: number) =>
  v ? new Date(v).toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit", hour12: false }) : "";
const when = (v: number) =>
  v && Date.now() - v > 86400000
    ? new Date(v).toLocaleDateString(uiLocale(), { month: "short", day: "numeric" })
    : recent(v);
const amount = (n: number, zh: string, en: string) =>
  isEnglish() ? n + " " + en + (n === 1 ? "" : "s") : n + " " + zh;
function title(tab: Tab) {
  return {
    hub: t("项目工作台", "Project hub"),
    home: t("工作台", "Home"),
    team: t("协作", "Team"),
    sessions: t("会话", "Sessions"),
    files: t("成果", "Files"),
    settings: t("设置", "Settings"),
    hosts: t("我的电脑", "Computers"),
    new: t("新建任务", "New task"),
    work: t("恢复中心", "Recovery"),
  }[tab];
}
const hostLabel = (h: Machine) => siteName(h.site) || h.board?.host.name || t("主入口", "Main host");
function icon(icon: string, label: string, action: () => void, style = "") {
  const b = el("button", "mc-icon " + style);
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.append(glyph(icon));
  b.onclick = action;
  return b;
}
function link(text: string, icon: string, run: () => void, hint = "", suffix = "right") {
  const b = el("button", "mc-option"),
    span = el("span", "", text);
  if (hint) span.append(el("small", "", hint));
  b.type = "button";
  b.append(glyph(icon), span);
  if (suffix) b.append(glyph(suffix));
  b.onclick = run;
  return b;
}
function action(label: string, run: () => void, kind = "") {
  const b = el("button", "mc-action " + kind, label);
  b.type = "button";
  b.onclick = run;
  return b;
}
const finished = (i: DashboardItem) => ["failed", "finished", "stopped"].includes(i.state);
const attention = (i: DashboardItem) => waiting(i) || !!i.unread;
const running = (i: DashboardItem) => ["queued", "working"].includes(i.state);
function state(i: DashboardItem) {
  switch (i.state) {
    case "saved":
      return t("已存", "Saved");
    case "approval":
      // An answer on its way to OMP, a command with its name, anything else.
      return i.waitingKey ? msg("等待 Mac 确认") : stateWord(i.tool === undefined ? "waiting" : "approval");
    case "queued":
      return t("排队中", "Queued");
    case "paused":
      return t("队列已暂停", "Queue paused");
    case "working":
      return t("进行中", "Running");
    case "ready":
      return t("就绪", "Ready");
    default:
      return stateWord(i.cut ? "cut" : i.state);
  }
}
function phaseLabel(s: WorkState) {
  return {
    unsent: t("未发送", "Not sent"),
    held: t("待发", "Queued"),
    sending: t("等回执", "Sending"),
    observed: t("已送达", "Received"),
    running: t("执行中", "Running"),
    waiting: stateWord("waiting"),
    uncertain: t("送达待核对", "Check delivery"),
    failed: stateWord("failed"),
    finished: stateWord("finished"),
    stopped: stateWord("stopped"),
    dismissed: "",
  }[s];
}
function groupTitle(root: HTMLElement, label: string, count?: number) {
  const h = el("h3", "mc-section", label);
  if (count !== undefined) h.append(el("span", "", String(count)));
  root.append(h);
  return h;
}
function note(parent: HTMLElement, line: string) {
  parent.append(el("p", "mc-note", line));
}
function busyLabel(h: Machine) {
  return h.status === "offline"
    ? t("检查连接", "Check connection")
    : h.status === "login"
      ? t("待连接", "Connect")
      : !h.board
        ? t("正在连接…", "Connecting…")
        : !h.board.host.control
          ? t("同步查看", "Viewing")
          : amount(h.board.host.sessions, "个会话", "session");
}
function localBoard(rooms: Room[], catalog: Catalog, demo: boolean): HostBoard {
  const done = catalog.library?.completed ?? [],
    asked = new Map(rooms.map((r) => [askingTicket(r, done), r.id]));
  const items: DashboardItem[] = rooms
    .filter((r) => !r.lab)
    .map((r) => {
      const ref = roomRef(r);
      const waits = r.waiting && !(r.question && !r.question.sent);
      return {
        id: r.id,
        room: r.id,
        ref,
        title: displayTitle(catalog.library?.marks[ref], r.alias),
        project: r.info?.project,
        state:
          r.question && !r.question.sent
            ? "question"
            : r.waiting
              ? "approval"
              : r.queue?.paused
                ? "paused"
                : r.working
                  ? "working"
                  : r.queue?.items.length
                    ? "queued"
                    : "ready",
        at: r.progress?.start ?? r.rest ?? r.rows.at(-1)?.at ?? 0,
        steps: r.progress?.steps ?? 0,
        files: catalog.library?.outputs?.[r.id]?.total ?? 0,
        queue: r.queue?.items.length,
        waitingKey: r.question?.id,
        step: r.now?.step,
        note: waits ? r.now?.approve?.doing : r.working ? r.now?.doing : undefined,
        tool: waits ? r.now?.approve?.tool : undefined,
        // The result carries the question. Without one it is the session itself.
        asks: (asks(r) && !askingTicket(r, done)) || undefined,
      };
    });
  for (const a of (catalog.archive ?? [])
    .filter((a) => !a.active && !catalog.library?.marks["w:" + a.short]?.archived)
    .slice(0, 24)) {
    const ref = "w:" + a.short;
    items.push({
      id: "saved-" + a.short,
      room: "",
      ref,
      title: displayTitle(catalog.library?.marks[ref], a.alias),
      state: "saved",
      at: a.last,
      steps: 0,
      files: 0,
    });
  }
  for (const q of done) {
    const match = items.find((i) => i.room === q.room || (i.ref && i.ref === q.ref));
    items.push({
      id: q.id,
      // The question is answered in the session as it is open now.
      room: asked.get(q) ?? q.room,
      ref: q.ref,
      title: match?.title || "#" + q.ref.slice(2),
      state: q.kind,
      at: q.at,
      steps: q.steps,
      files: q.count,
      unread: q.unread,
      asks: asked.has(q) || undefined,
    });
  }
  return {
    host: {
      id: "local",
      name: demo ? t("演示主机", "Demo host") : siteName(activeSite) || t("本机", "This host"),
      platform: "OMP",
      version: "",
      total: 0,
      free: 0,
      sessions: rooms.length,
      background: 0,
      control: !!catalog.client?.control || demo,
      native: !!catalog.nativeNew,
      discovery: !!catalog.desktop,
    },
    items,
    recoverable: 0,
    alerts: 0,
    waiting: catalog.library?.waiting,
    waitingUnreadable: catalog.library?.waitingUnreadable,
  };
}

type Props = {
  rooms: () => Room[];
  catalog: () => Catalog;
  current: () => Room | undefined;
  demo: boolean;
  offline: () => boolean;
  ask: (q: Auxiliary, signal?: AbortSignal) => Promise<any>;
  before: () => void;
  back: () => void;
  deferForNavigation: (id?: string) => boolean;
  canNavigate: () => boolean;
  dismissPreview: () => void;
  changedLayout: () => void;
  reopenInbox: (mode: import("./inbox.ts").InboxMode) => void;
  select: (id: string) => void;
  canWrite: (id: string) => boolean;
  saved: (id: string) => void;
  openProject: (mode: HubPanel, id?: string) => void;
  pickRecord: (r: import("../src/commands.ts").MacRecord) => void;
  result: (id: string) => void;
  open: (
    action:
      | "settings"
      | "tasks"
      | "projects"
      | "materials"
      | "intake"
      | "get"
      | "sessions"
      | "health"
      | "resources"
      | "notify"
      | "queue"
      | "pickup"
      | "mac"
      | "question",
  ) => void;
  recover: (room: string, text: string) => boolean;
  canSwitch: () => Promise<boolean>;
  seen: ReturnType<typeof seenRows>;
  create: (kind: "default" | "isolated", alias: string) => void;
};

export function station(o: Props) {
  const root = $("station"),
    shell = $("shell");
  const side = el("div", "mc-side"),
    nav = el("nav", "mc-nav"),
    bar = el("div", "mc-header"),
    main = el("div", "mc-main"),
    rail = el("div", "mc-rail"),
    content = el("div", "mc-content"),
    aside = el("div", "mc-aside"),
    status = el("div", "mc-status");
  const hosts = new Map<string, Machine>(
    ["", ...peers.map((p) => p.origin)].map((site) => [site, { site, status: "loading" }]),
  );
  const local = hosts.get(activeSite)!;
  const selected = () => o.catalog().client;
  const badge = (h: Machine) => (h.site ? new URL(h.site).hostname : location.hostname);
  const others = () => [...hosts.values()].filter((h) => h !== local);
  let tab: Tab = "home",
    origin: string | undefined,
    phase: Phase = "all",
    selectedTask = "",
    search = "",
    shown = 0,
    active = false,
    busy = false,
    signature = "",
    lastUpdate = 0;
  let epoch: string | undefined,
    page: RecoveryPage | undefined,
    source: HTMLElement | null = null;
  let timer = 0,
    delayed = 0,
    createdTitle = "";
  // The rows of Codex per computer as this page first heard of them since it was opened.
  const held = new Map<Machine, WaitingItem[]>();
  // They hold still for an owner who taps, scrolls or types here or has just come back. A page that
  // nobody has touched for a minute follows the computer: otherwise one session would leave a row for
  // each of its replies. `moved`: where a drawing has put the list, which is no scroll of the owner's.
  let touched = 0,
    moved = -1;
  const touch = () => void (touched = Date.now());
  const buttons = new Map<Tab, HTMLButtonElement>();
  const keepInert = new Set<HTMLElement>();
  const heading = el("h1", "");
  heading.tabIndex = -1;
  heading.id = "stationTitle";
  const titleBlock = el("div", "mc-title");
  titleBlock.append(heading, status);
  const logo = el("div", "mc-brand");
  const img = el("img", "");
  img.src = $<HTMLImageElement>("openDrawer").querySelector("img")?.src || "/omp/favicon.svg";
  img.alt = "OMP";
  img.width = 29;
  img.height = 29;
  const badgeLogo = img.cloneNode() as HTMLImageElement;
  badgeLogo.className = "mc-monogram";
  badgeLogo.alt = "";
  logo.append(img, el("strong", "", "omp pocket"));
  const mainHosts = el("div", "mc-computers");
  const closeBtn = icon("shellIcon", "", hide),
    refreshBtn = icon("refreshIcon", "", () => {
      held.clear();
      void refresh(true);
    }),
    addBtn = icon("plus", "", () => (tab === "team" ? team.start() : show("new")), "mc-primary");
  const phoneBrand = el("button", "mc-origin");
  phoneBrand.append(glyph("pc"), el("span", ""), glyph("chev"));
  phoneBrand.onclick = () => show("hosts");
  const tools = el("div", "mc-leading");
  const find = el("input", "mc-search");
  find.type = "search";
  find.autocomplete = "off";
  find.setAttribute("autocapitalize", "off");
  find.oninput = () => {
    search = find.value.trim().toLowerCase();
    draw();
  };
  const hostSwitch = el("div", "mc-filter");
  const tabs = el("div", "mc-tabs");
  const col = el("div", "mc-pages");
  const body = el("div", "mc-body");
  const mobile = el("div", "mc-glass");
  side.append(logo, mainHosts);
  bar.append(badgeLogo, titleBlock, phoneBrand, refreshBtn, addBtn, closeBtn);
  tools.append(hostSwitch, tabs, find);
  main.append(tools, content);
  body.append(main, aside);
  col.append(bar, body);
  rail.append(side);
  mobile.append(nav);
  root.append(rail, col, mobile);
  root.setAttribute("role", "region");
  root.setAttribute("aria-labelledby", "stationTitle");
  const opener = $<HTMLButtonElement>("stationOpen"),
    brand = $<HTMLButtonElement>("brandHome"),
    viaInfo = $<HTMLButtonElement>("homeInfo"),
    pickup = $<HTMLButtonElement>("pickupInfo"),
    homePrompt = $<HTMLButtonElement>("startHome");
  const identity = $("activeSiteName");
  const order: Tab[] = ["home", "sessions", "team", "files", "settings"];
  const team = cooperation(content, aside, main, {
    demo: o.demo,
    hasSupport: () => o.demo || (o.catalog().version ?? 0) >= 21,
    client: selected,
    active: () => active && tab === "team",
    host: () =>
      o.demo
        ? t("离线演示", "Offline demo")
        : activeSite
          ? siteName(activeSite) + " · " + new URL(activeSite).host
          : location.host,
    current: () => o.current()?.id,
    room: (id) => o.rooms().find((r) => r.id === id),
    canWrite: o.canWrite,
    offline: o.offline,
    open: (id) => {
      if (o.rooms().some((s) => s.id === id)) {
        hide();
        o.select(id);
        if (o.current()?.question && !o.current()?.question?.sent) o.open("question");
      } else toast(t("请刷新会话列表。", "Refresh the session list."));
    },
    result: (id) => {
      hide();
      o.result(id);
    },
    draft: (id, value) => {
      if (!o.canWrite(id) || !o.recover(id, value)) return false;
      hide();
      toast(t("已填入草稿，请核对后发送。", "Draft ready. Review before sending."));
      return true;
    },
    recover: () => show("work"),
    start: () => show("sessions"),
    request: o.ask,
    status: (label) => {
      status.textContent = status.title = label;
      refreshBtn.hidden = team.editing();
      addBtn.hidden = true;
    },
    back: hide,
    focus: () => heading.focus({ preventScroll: true }),
    label: phaseLabel,
  });
  const expanded = new Set<string>();
  const hub = projectHub({
    ...o,
    jobs: () => localBoard(o.rooms(), o.catalog(), o.demo).items,
    visible: () => active && tab === "hub",
    didLayout: () => path.align(),
    home: () => active && tab === "home" && (origin === undefined || origin === local.site),
    open: (target) => show("hub", target),
    refresh: () => void refresh(true),
    panel: (mode, id) => {
      if (hub.available() && active && tab === "hub") o.openProject(mode, id);
    },
    pick: (entry) => {
      if (!active || tab !== "hub" || !hub.available()) return;
      const latest = o.catalog().desktop?.find((x) => x.key === entry.key);
      if (!latest || latest.state !== entry.state || latest.last !== entry.last) {
        void refresh(true);
        toast(t("会话已变化，请重新选择。", "The session changed. Choose it again."));
        return;
      }
      if (entry.state === "held" || entry.state === "unverified") hide();
      o.pickRecord(latest);
    },
    row: (item) => row({ host: local, item }),
    fallback: () => go("projects"),
    share: () => go("mac"),
  });
  function listPlace(): ListPlace | undefined {
    if (!active || (tab !== "home" && tab !== "sessions" && tab !== "files" && tab !== "hub")) return;
    const project = tab === "hub" ? hub.place() : undefined;
    if (tab === "hub" && !project) return;
    return { tab, origin, phase, query: find.value, expanded: [...expanded], project };
  }
  function listLabel(place: ReturnPlace) {
    if (place.tab === "inbox")
      return place.mode === "projects"
        ? t("按项目", "By project")
        : place.mode === "all"
          ? t("全部任务", "All tasks")
          : t("待办", "Inbox");
    if (place.project) {
      const lane = place.project.lane;
      return (
        place.project.name +
        (lane === "summary"
          ? ""
          : " · " + (lane === "results" ? t("成果", "Results") : t("会话", "Sessions")))
      );
    }
    if (place.tab !== "home" || place.phase === "all") return title(place.tab);
    return { actions: t("待处理", "To do"), live: t("进行中", "Running"), past: t("已完成", "Done") }[
      place.phase
    ];
  }
  const path = workPath({
    ...o,
    main,
    root,
    origin: listPlace,
    label: listLabel,
    projectAllowed: hub.available,
    items: () => localBoard(o.rooms(), o.catalog(), o.demo).items,
    prepare: (prompt) => {
      if (document.querySelector("dialog[open]:not(#questionDialog)") || !o.deferForNavigation(prompt))
        return false;
      o.before();
      o.dismissPreview();
      return true;
    },
    layout: o.changedLayout,
    step: (item) => visit({ item, host: local }),
    resume: (place) => {
      if (place.tab === "inbox") {
        o.reopenInbox(place.mode);
        path.restore(place);
        path.align();
      } else show(place.tab, undefined, place);
    },
  });
  function hubLink() {
    const b = link(title("hub"), "folder", () => show("hub"), hostLabel(local));
    b.classList.add("hub-entry");
    return b;
  }
  function labels() {
    const icons = ["homeIcon", "shellIcon", "agentsIcon", "documents", "sliders"];
    for (const [i, k] of order.entries()) {
      const b = buttons.get(k) ?? el("button", "mc-tab");
      b.type = "button";
      b.dataset.tab = k;
      b.onclick = () => show(k);
      b.replaceChildren(glyph(icons[i]), el("span", "", title(k)));
      buttons.set(k, b);
      nav.append(b);
    }
    for (const [b, str] of [
      [opener, title("home")],
      [brand, title("home")],
      [closeBtn, t("返回终端", "Back to terminal")],
      [refreshBtn, t("刷新", "Refresh")],
      [addBtn, title("new")],
      [phoneBrand, title("hosts")],
    ] as const) {
      b.setAttribute("aria-label", str);
      b.title = str;
    }
    $("agentsInfo").replaceChildren(
      glyph("agentsIcon"),
      document.createTextNode(title("team")),
      el("kbd", "", "/agents"),
    );
    $("agentsInfo").onclick = () => show("team");
    viaInfo.replaceChildren(
      glyph("homeIcon"),
      document.createTextNode(title("home")),
      el("kbd", "", "/home"),
    );
    homePrompt.replaceChildren(
      glyph("homeIcon"),
      el("span", "", title("home")),
      el("b", "", "/home"),
      glyph("right", "next"),
    );
    pickup.replaceChildren(glyph("phoneIcon"), document.createTextNode(t("设备接力", "Device handoff")));
    nav.setAttribute("aria-label", t("页面", "Pages"));
    find.placeholder = t("查找会话或项目", "Find a session or project");
    find.setAttribute("aria-label", find.placeholder);
  }
  function size() {
    const wide = root.clientWidth >= 740 && root.clientHeight >= 395;
    root.classList.toggle("mc-wide", wide);
    if (wide && nav.parentElement !== side) side.insertBefore(nav, mainHosts);
    else if (!wide && nav.parentElement !== mobile) mobile.append(nav);
    root.classList.toggle("mc-long", root.clientWidth >= 1130 && root.clientHeight >= 500);
  }
  const observer = new ResizeObserver(size);
  observer.observe(root);
  // Keys go to the page itself when the row that had the focus was drawn anew.
  for (const what of ["pointerdown", "wheel", "keydown"])
    window.addEventListener(what, touch, { capture: true, passive: true });
  root.addEventListener(
    "scroll",
    (e) => {
      if (e.target === main && main.scrollTop === moved) moved = -1;
      else touch();
    },
    true,
  );
  type IntakeStatus = {
    count: number;
    remote?: number;
    skipped?: number;
    enabled?: boolean;
    failed?: boolean;
  };
  let intake: IntakeStatus | undefined;
  let checkedIntake = 0;
  function reset() {
    expanded.clear();
    intake = undefined;
    search = "";
    find.value = "";
    phase = "all";
    selectedTask = "";
    origin = undefined;
    signature = "";
  }
  function show(which: Tab = "home", target?: HubTarget, place?: ReturnPlace & ListPlace) {
    if ($("shell").hidden) return;
    path.cancel();
    o.before();
    if (!active) {
      source = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      for (const el of shell.children)
        if (el instanceof HTMLElement && el !== root && el.id !== "notices" && !el.inert) {
          keepInert.add(el);
          el.inert = true;
        }
      shell.classList.add("station-on");
      active = true;
      root.hidden = false;
      size();
    }
    clearTimeout(timer);
    clearTimeout(delayed);
    refreshBtn.removeAttribute("aria-busy");
    if (tab === "team" && which !== "team") team.sleep();
    if (tab === "hub") hub.leave();
    if (which !== "new") createdTitle = "";
    reset();
    tab = which;
    held.clear();
    touch();
    o.seen.again();
    if (place) {
      phase = place.phase;
      origin = place.origin;
      find.value = place.query;
      search = place.query.trim().toLowerCase();
      for (const key of place.expanded) expanded.add(key);
      path.restore(place);
    }
    if (tab === "hub") hub.enter(target, place?.project);
    main.scrollTop = 0;
    ++shown;
    busy = false;
    page = undefined;
    paint();
    if (which === "team") team.show();
    else void refresh(true);
    heading.focus({ preventScroll: true });
  }
  function hide() {
    if (!active) return;
    path.stopRestore();
    if (tab === "team") team.sleep();
    hub.leave();
    active = false;
    shown++;
    busy = false;
    clearTimeout(timer);
    clearTimeout(delayed);
    for (const node of keepInert) node.inert = false;
    keepInert.clear();
    root.hidden = true;
    shell.classList.remove("station-on");
    page = undefined;
    createdTitle = "";
    content.replaceChildren();
    aside.replaceChildren();
    o.back();
    if (source?.isConnected) source.focus({ preventScroll: true });
    source = null;
  }
  function wipe() {
    path.cancel();
    hide();
    hub.clear();
    team.reset();
    for (const m of hosts.values()) {
      m.board = undefined;
      m.seen = undefined;
      m.status = "loading";
    }
    identity.textContent = "";
    mainHosts.replaceChildren();
  }
  function go(action: Parameters<Props["open"]>[0]) {
    hide();
    o.open(action);
  }
  async function travel(h: Machine, destination: Landing) {
    if (h === local) return land(destination);
    const before = tab;
    if (team.guard()) {
      toast(t("请先完成或放弃协作分工。", "Finish or discard the assignment before switching."));
      return;
    }
    if (!(await o.canSwitch())) {
      toast(
        t("请先保存未发内容，并等当前操作完成。", "Save pending work and finish the current action first."),
      );
      return;
    }
    if (!active || before !== tab || !hosts.has(h.site)) return;
    o.before();
    try {
      jumpSite(h.site, destination);
    } catch {
      toast(t("浏览器无法保存切换状态。", "The browser could not save the switch."));
    }
  }
  function land(dest: Landing) {
    path.cancel();
    if (dest.type === "new" || dest.type === "home" || dest.type === "work" || dest.type === "files")
      return show(dest.type);
    if (dest.type === "handoff") {
      if (dest.id && o.rooms().some((r) => r.id === dest.id)) {
        hide();
        o.select(dest.id);
        return o.open("pickup");
      }
      return show("sessions");
    }
    if (dest.type === "switch") return show("sessions");
    hide();
    if (dest.type === "saved" && dest.id && /^[a-f0-9]{8}$/.test(dest.id)) return o.saved(dest.id);
    if (dest.type === "task" && dest.id) return o.result(dest.id);
    if (dest.type === "session" && dest.id && o.rooms().some((x) => x.id === dest.id))
      return o.select(dest.id);
    show("sessions");
  }
  function drawMachine(h: Machine, manage = false) {
    const label = hostLabel(h),
      data = h.board?.host;
    const b = el("button", "mc-machine");
    b.type = "button";
    b.classList.toggle("chosen", h === local);
    b.append(el("i", "mc-lamp " + h.status));
    const name = el("span", "", label);
    name.append(
      el(
        "small",
        "",
        manage
          ? [badge(h), data?.platform, busyLabel(h)].filter(Boolean).join(" · ")
          : h === local && tab === "hub" && hub.available()
            ? amount(o.rooms().filter((s) => !s.lab).length, "个会话", "session")
            : busyLabel(h),
      ),
    );
    b.append(name, glyph(h === local ? "tick" : "right"));
    b.onclick = () => {
      if (manage) travel(h, { type: "switch" });
      else {
        show("sessions");
        origin = h.site;
        paint();
      }
    };
    b.dataset.site = h.site;
    return b;
  }
  function chooseHost(h: Machine) {
    const b = action(
      hostLabel(h),
      () => {
        origin = h.site;
        phase = "all";
        paint();
      },
      "mc-host-chip",
    );
    b.setAttribute("aria-pressed", String(origin === h.site));
    b.prepend(el("i", "mc-lamp " + h.status));
    return b;
  }
  function paint() {
    if (!active) return;
    if (o.demo && tab === "team")
      local.board = localBoard(
        o.rooms().filter((r) => !r.lab),
        o.catalog(),
        true,
      );
    heading.textContent = title(tab);
    const machines = [...hosts.values()];
    const ready = machines.filter((h) => h.status === "online").length;
    const now = t("更新于 ", "Updated ") + recent(local.seen || Date.now());
    const syncLabel = o.demo
      ? t("离线演示", "Offline demo")
      : tab === "work" && page
        ? hostLabel(local) + " · " + now
        : hosts.size > 1
          ? hostLabel(local) + " · " + ready + "/" + hosts.size + t(" 在线", " online")
          : local.status === "online"
            ? now
            : busyLabel(local);
    status.textContent = status.title = tab === "hub" ? hub.title() : syncLabel;
    phoneBrand.setAttribute("aria-label", title("hosts") + " · " + hostLabel(local));
    root.dataset.tab = tab;
    phoneBrand.querySelector("span")!.textContent = hostLabel(local);
    mainHosts.replaceChildren();
    const h = groupTitle(mainHosts, title("hosts"));
    h.append(icon("sliders", t("主机设置", "Manage hosts"), () => show("hosts")));
    for (const item of machines) mainHosts.append(drawMachine(item));
    for (const [k, b] of buttons)
      b.setAttribute(
        "aria-current",
        k === tab ||
          (k === "settings" && tab === "hosts") ||
          (k === "home" && ["work", "new", "hub"].includes(tab))
          ? "page"
          : "false",
      );
    addBtn.hidden = tab === "new" || tab === "hub";
    refreshBtn.hidden = ["new", "settings"].includes(tab);
    hostSwitch.hidden = hosts.size === 1 || !["home", "sessions", "files"].includes(tab);
    hostSwitch.replaceChildren();
    if (!hostSwitch.hidden) {
      const a = action(
        t("所有主机", "All hosts"),
        () => {
          origin = undefined;
          paint();
        },
        "mc-host-chip",
      );
      a.setAttribute("aria-pressed", String(origin === undefined));
      hostSwitch.append(a, ...machines.map(chooseHost));
    }
    tabs.hidden = tab !== "home";
    find.hidden = tab !== "sessions" && tab !== "files";
    // A list that got shorter moves by itself.
    const top = main.scrollTop;
    draw();
    if (main.scrollTop !== top) moved = main.scrollTop;
    path.align();
  }
  const all = () =>
    [...hosts.values()]
      .filter((h) => origin === undefined || origin === h.site)
      .flatMap((host) => (host.board?.items ?? []).map((item) => ({ item, host })))
      .sort((a, b) => b.item.at - a.item.at);
  function visit({ host, item: i }: Entry) {
    if (i.state === "saved") return travel(host, { type: "saved", id: i.ref.slice(2) });
    // The question is answered in the session. Among the files the result itself is wanted.
    const files = tab === "files" || (tab === "hub" && hub.place()?.lane === "results");
    if (finished(i)) return travel(host, { type: "task", id: i.asks && !files ? i.room : i.id });
    if (host !== local) return travel(host, { type: "session", id: i.room });
    if (!o.rooms().some((s) => s.id === i.room)) {
      void refresh(true);
      return;
    }
    hide();
    o.select(i.room);
    if (i.state === "question") o.open("question");
    if (i.state === "paused" || i.state === "queued") o.open("queue");
  }
  function row(e: Entry) {
    const { host: h, item: i } = e;
    // An open session says the same as its result.
    const asking =
      i.asks ||
      (i.state === "ready" &&
        (h === local
          ? o.rooms().some((r) => r.id === i.room && asks(r))
          : h.board?.items.some((x) => x.asks && x.ref === i.ref)));
    const button = el("button", "mc-row");
    button.type = "button";
    button.dataset.job = i.id;
    button.dataset.state = i.state;
    button.classList.toggle("mc-asks", !!asking);
    const sign = el("span", "mc-sign");
    sign.append(
      glyph(
        asking
          ? "prompt"
          : {
              saved: "clock",
              question: "prompt",
              approval: "lock",
              queued: "clock",
              paused: "pauseMark",
              working: "activityIcon",
              finished: i.files ? "documents" : "tick",
              failed: "warningMark",
              stopped: "stopBlock",
              ready: "shellIcon",
            }[i.state] || "shellIcon",
      ),
    );
    const block = el("span", "mc-label");
    const review = i.state === "finished" && i.unread && !asking;
    // One line of content first. The counters only fill in when there is none.
    const words =
      i.state === "approval" && i.tool !== undefined
        ? approvalLine(i.tool, i.note)
        : i.state === "working"
          ? workLine({ step: i.step, doing: i.note })
          : i.why
            ? whyLine(i.why, i.until)
            : i.note;
    const tags = [
      hosts.size > 1 ? hostLabel(h) : "",
      review ? state(i) : "",
      i.topic ? i.title : words ? "" : i.project,
      words,
      i.agents?.active
        ? t(
            i.agents.active + "/" + i.agents.total + " 子任务运行中",
            i.agents.active + "/" + i.agents.total + " agents active",
          )
        : i.agents?.failed
          ? t(i.agents.failed + " 个子任务中断", i.agents.failed + " agents interrupted")
          : "",
      i.files ? amount(i.files, "个文件", "file") : "",
      i.steps && !words ? amount(i.steps, "步", "step") : "",
      i.queue ? amount(i.queue, "条待发", "queued message") : "",
    ].filter(Boolean);
    if (!tags.length) tags.push(i.ref ? "#" + i.ref.slice(2) : hostLabel(h));
    block.append(el("strong", "", i.topic || i.title), el("small", "", tags.join(" · ")));
    const right = el("span", "mc-when");
    right.append(
      el("b", "", asking ? stateWord("question") : review ? t("待查看", "Review") : state(i)),
      el("time", "", i.state === "working" ? ran(Date.now() - i.at) : when(i.at)),
    );
    button.append(sign, block, right, glyph("right"));
    if (i.unread) sign.append(el("i", "mc-dot"));
    if (h === local) {
      path.register(button, i);
      button.onclick = () => path.start(button, i, () => visit(e));
    } else button.onclick = () => visit(e);
    return button;
  }
  const codexOf = (h: Machine) => codexGroup(h.board, held.get(h));
  function codexRow(h: Machine, w: WaitingItem, name: string) {
    const button = el("button", "mc-row mc-codex"),
      sign = el("span", "mc-sign"),
      block = el("span", "mc-label");
    button.type = "button";
    button.dataset.waiting = w.key;
    button.dataset.kind = w.state;
    button.dataset.seen = String(w.seen);
    // Another computer hears nothing from here.
    if (!w.seen && h === local && !activeSite) button.dataset.unseen = w.key;
    sign.append(glyph(waitingIcon(w)));
    block.append(
      el("strong", "", w.name || "Codex"),
      el("time", "", waited(Date.now() - w.at)),
      el("small", "", waitingWords(w)),
      ...seenWord(w),
    );
    button.append(sign, block);
    // As long as in the pending list: this is a whole sentence.
    button.onclick = () => toast(answerAt(name, w.state), 4000);
    return button;
  }
  function codexRows(h: Machine) {
    const group = codexOf(h),
      name = h === local && !activeSite ? "" : hostLabel(h);
    if (!group) return;
    groupTitle(
      content,
      "Codex" + (hosts.size > 1 ? " · " + hostLabel(h) : ""),
      group.rows.length || undefined,
    );
    content.append(...group.rows.map((w) => codexRow(h, w, name)));
    if (group.unreadable) content.append(unreadableLine("mc-note", name));
  }
  function rows(part: HTMLElement, section: string, text: string, entries: Entry[], count = 100) {
    if (!entries.length) return;
    groupTitle(part, text, entries.length);
    if (expanded.has(section)) count = entries.length;
    for (const e of entries.slice(0, count)) part.append(row(e));
    if (entries.length > count)
      part.append(
        action(
          t("查看全部", "Show all"),
          () => {
            expanded.add(section);
            draw();
          },
          "mc-more",
        ),
      );
  }
  function navRecovery(h: Machine, count: number) {
    return link(
      t("待核对的指令", "Check pending commands"),
      "returnIcon",
      () => travel(h, { type: "work" }),
      hostLabel(h) + " · " + amount(count, "条记录", "item"),
    );
  }
  function draw() {
    if (!active) return;
    if (tab === "hub") {
      aside.replaceChildren();
      hub.show(content);
      return;
    }
    if (tab === "team") {
      team.paint();
      return;
    }
    const items = all(),
      todo = items.filter(({ item: i }) => attention(i)),
      live = items.filter(({ item: i }) => running(i) && !attention(i)),
      done = items.filter(({ item: i }) => finished(i));
    const available = [...hosts.values()].filter((h) => origin === undefined || origin === h.site);
    const inbox =
      local.board?.host.control && local.board.host.native && selected()?.control && available.includes(local)
        ? intake
        : undefined;
    const pendingFiles = inbox?.count ?? 0;
    const n =
      (pendingFiles ? 1 : 0) +
      available.reduce(
        (sum, h) =>
          sum +
          (h.board?.recoverable ?? 0) +
          (h.board?.alerts ?? 0) +
          (h.board?.waiting ?? []).filter((w) => !w.seen).length,
        todo.length,
      );
    const at = document.activeElement instanceof HTMLElement ? document.activeElement.dataset : undefined,
      focus = at?.job ?? at?.waiting;
    content.replaceChildren();
    aside.replaceChildren();
    groupTitle(aside, t("快捷操作", "Quick actions"));
    aside.append(
      link(title("work"), "returnIcon", () => show("work")),
      link(t("主机任务", "Host tasks"), "list", () => go("tasks")),
      link(t("连接状态", "Connection"), "wifi", () => go("health")),
    );
    if (hub.available() && tab !== "home" && tab !== "sessions") aside.append(hubLink());
    if (local.board?.host.native)
      aside.append(link(t("项目目录", "Projects"), "folder", () => go("projects")));
    if (local.board?.host.native && (o.demo || ((o.catalog().version ?? 0) >= 22 && selected()?.control)))
      aside.append(link(t("项目材料", "Materials"), "documents", () => go("materials")));
    if (tab === "home") {
      tabs.replaceChildren();
      const modes: [Phase, string, number][] = [
        ["all", t("全部", "All"), 0],
        ["actions", t("待处理", "To do"), n],
        ["live", t("进行中", "Running"), live.length],
        ["past", t("已完成", "Done"), done.length],
      ];
      for (const [k, label, num] of modes) {
        const b = action(
          label,
          () => {
            phase = k;
            draw();
            main.scrollTop = 0;
          },
          "mc-tab-filter",
        );
        if (k !== "all") b.append(el("span", "", String(num)));
        b.dataset.mode = k;
        b.setAttribute("aria-pressed", String(k === phase));
        tabs.append(b);
      }
      if (phase === "all" && available.includes(local)) hub.pinned(content);
      if (phase === "all" || phase === "actions") {
        for (const h of available) {
          if (h.board?.recoverable) content.append(navRecovery(h, h.board.recoverable));
          for (const room of h.board?.pickupRooms ?? []) {
            const target = h.board?.items.find((q) => q.room === room);
            content.append(
              link(
                t("待接收的草稿", "Incoming handoff"),
                "phoneIcon",
                () => travel(h, { type: "handoff", id: room }),
                hostLabel(h) + (target ? " · " + target.title : ""),
              ),
            );
          }
          if (h.board?.issue)
            content.append(
              link(
                t("主机存储需要检查", "Check host storage"),
                "warningMark",
                () => travel(h, { type: "work" }),
                hostLabel(h),
              ),
            );
        }
        rows(content, "actions", t("等你处理", "Needs you"), todo);
        for (const h of available) codexRows(h);
        if (inbox && (pendingFiles || inbox.enabled || inbox.failed)) {
          const hint = inbox.failed
            ? t("暂时无法读取，点此检查", "Unavailable · Check intake")
            : inbox.remote
              ? inbox.remote + t(" 份待下载到 Mac", " to download on Mac")
              : pendingFiles
                ? t("选择项目", "Choose a project")
                : inbox.skipped
                  ? t("有项目已跳过，点此查看", "Some items skipped · Check folder")
                  : t("暂无新文件，打开收件夹", "No new files · Open folder");
          content.append(
            link(
              pendingFiles
                ? t("iCloud 待归档", "iCloud intake") + " · " + pendingFiles
                : t("iCloud 收件夹", "iCloud folder"),
              inbox.failed ? "warningMark" : "documents",
              () => go("intake"),
              hostLabel(local) + " · " + hint,
            ),
          );
        }
        if (
          !n &&
          !inbox?.failed &&
          !available.some(codexOf) &&
          available.every((h) => h.status === "online" && h.board?.host.control && !h.board.issue)
        )
          note(content, t("暂时没有待处理的事项。", "You're caught up."));
      }
      if (phase === "all" || phase === "live") {
        rows(content, "live", t("正在执行", "In progress"), live);
        if (!live.length && phase === "live")
          note(content, t("当前没有运行中的任务。", "No tasks are running."));
      }
      if (phase === "all") {
        const ready = items.filter(
          ({ host, item: i }) =>
            i.state === "ready" && !todo.some((x) => x.host === host && x.item.room === i.id),
        );
        if (ready.length) rows(content, "ready", t("继续会话", "Pick up a session"), ready, 4);
        const recent = items.filter(
          (e) =>
            e.item.state === "saved" && !todo.some((x) => x.host === e.host && x.item.ref === e.item.ref),
        );
        if (!ready.length && !live.length) rows(content, "recent", t("最近使用", "Recently used"), recent, 4);
      }
      if (phase === "all" || phase === "past") {
        const list = phase === "past" ? done : done.filter((e) => !attention(e.item));
        rows(
          content,
          "past",
          phase === "past" ? t("最近 7 天", "Last 7 days") : t("最近完成", "Recently finished"),
          list,
          phase === "past" ? 96 : 5,
        );
        if (phase === "past" && !done.length)
          note(content, t("近 7 天没有已完成记录。", "No results from the last seven days."));
      }
      if (!items.length && local.status === "online" && local.board?.host.control) {
        content.append(
          link(t("新建任务", "New task"), "plus", () => show("new")),
          link(t("打开最近的会话", "Open recent sessions"), "clock", () => go("sessions")),
        );
      }
      if (local.status === "loading") note(content, t("正在同步…", "Syncing…"));
      for (const h of available)
        if (h.status === "login" || h.status === "offline")
          content.append(
            link(
              hostLabel(h),
              "wifi",
              () => (h === local ? void refresh(true) : travel(h, { type: "home" })),
              busyLabel(h),
            ),
          );
      groupTitle(content, t("当前主机", "Current computer")).classList.add("mc-local-footer");
      content.append(
        link(title("work"), "returnIcon", () => show("work"), hostLabel(local)),
        link(t("待办和通知", "Tasks & alerts"), "notifyIcon", () => go("tasks")),
      );
    } else if (tab === "sessions" || tab === "files") {
      const list = items.filter(
        ({ item: i, host: h }) =>
          (tab === "sessions" ? !finished(i) : i.files > 0) &&
          (!search || [i.title, i.project, hostLabel(h), i.ref].join(" ").toLowerCase().includes(search)),
      );
      if (tab === "sessions") {
        if (hub.available() && available.includes(local)) content.append(hubLink());
        else if (local.board?.host.native && available.includes(local))
          content.append(link(t("项目目录", "Projects"), "folder", () => go("projects"), hostLabel(local)));
        content.append(
          link(t("最近与已存会话", "Recent & saved"), "clock", () => go("sessions"), hostLabel(local)),
        );
        if (local.board?.host.discovery)
          content.append(link(t("主机会话", "Host sessions"), "pc", () => go("mac"), hostLabel(local)));
        else if (local.board?.host.control && o.catalog().relay && !o.demo)
          content.append(
            link(t("接入分享", "Connect a share"), "pc", () => go("mac"), hostLabel(local) + " · /attach"),
          );
      } else if (local.board?.host.control)
        content.append(
          link(t("查看当前会话文件", "Current session files"), "folder", () => go("get"), hostLabel(local)),
        );
      rows(
        content,
        tab,
        tab === "sessions" ? t("在线会话", "Live sessions") : t("最近成果", "Recent files"),
        list.filter((e) => e.item.state !== "saved"),
      );
      if (tab === "sessions")
        rows(
          content,
          "saved",
          t("最近使用", "Recently used"),
          list.filter((e) => e.item.state === "saved"),
        );
      if (!list.length)
        note(
          content,
          search
            ? t("没有匹配的记录。", "No matches.")
            : tab === "sessions"
              ? t("没有在线会话。", "No live sessions.")
              : t("暂无可查看的成果。", "No files to review yet."),
        );
      for (const h of available)
        if (h !== local && (!h.board?.host.control || !h.board))
          content.append(link(hostLabel(h), "pc", () => travel(h, { type: "switch" }), busyLabel(h)));
    } else if (tab === "settings") settings();
    else if (tab === "hosts") hostPage();
    else if (tab === "new") create();
    else if (tab === "work") records();
    if (focus)
      Array.from(content.querySelectorAll<HTMLElement>("[data-job],[data-waiting]"))
        .find((el) => (el.dataset.job ?? el.dataset.waiting) === focus)
        ?.focus({ preventScroll: true });
    o.seen.watch();
  }

  function settings() {
    if (hub.available()) content.append(hubLink());
    groupTitle(content, t("设备", "Devices"));
    content.append(link(title("hosts"), "pc", () => show("hosts"), hostLabel(local)));
    if (!o.demo && selected()?.control)
      content.append(
        link(
          t("设备接力", "Device handoff"),
          "phoneIcon",
          () => go("pickup"),
          t("草稿、批注与验收", "Drafts, notes and reviews"),
        ),
      );
    content.append(
      link(t("连接与权限", "Connection & permissions"), "wifi", () => go("health")),
      link(
        t("主机资源", "Host resources"),
        "pc",
        () => go("resources"),
        t("进程、内存与空闲回收", "Processes, memory and idle release"),
      ),
      link(t("任务通知", "Notifications"), "notifyIcon", () => go("notify")),
    );
    groupTitle(content, t("使用偏好", "Preferences"));
    content.append(
      link(
        t("会话设置", "Session settings"),
        "sliders",
        () => go("settings"),
        t("语言、字号、玻璃与快捷键", "Language, text, glass and shortcuts"),
      ),
    );
    const intelligent = () => {
      try {
        return localStorage.getItem("pocket-landing") !== "terminal";
      } catch {
        return true;
      }
    };
    const mode = link(
      t("智能进入", "Smart start"),
      "homeIcon",
      () => {
        try {
          localStorage.setItem("pocket-landing", intelligent() ? "terminal" : "home");
        } catch {
          return;
        }
        draw();
      },
      intelligent()
        ? t("冷启动看待办，短暂离开保留会话", "Start on Home, keep your place on return")
        : t("启动时回到终端", "Start in the terminal"),
      intelligent() ? "tick" : "",
    );
    mode.setAttribute("role", "switch");
    mode.setAttribute("aria-checked", String(intelligent()));
    content.append(mode);
    groupTitle(content, t("任务", "Tasks"));
    content.append(link(title("work"), "returnIcon", () => show("work"), hostLabel(local)));
    note(
      content,
      t(
        "OMP Pocket " + version + " · 此设备的连接由各主机分别管理。",
        "OMP Pocket " + version + " · Each host manages its own device access.",
      ),
    );
  }
  function hostPage() {
    groupTitle(content, t("已登记", "Configured"), hosts.size);
    for (const host of [local, ...others()]) {
      const block = el("div", "mc-host-block");
      block.append(drawMachine(host, true));
      const data = host.board?.host;
      if (data) {
        const metrics = el("div", "mc-facts");
        if (data.total > 0)
          metrics.append(
            el(
              "span",
              "",
              (data.free / 1024).toFixed(1) +
                " / " +
                (data.total / 1024).toFixed(1) +
                t(" GB 可用", " GB free"),
            ),
          );
        metrics.append(el("span", "", amount(data.background, "个后台窗口", "background window")));
        if (data.version) metrics.append(el("span", "", "v" + data.version));
        block.append(metrics);
      }
      if (host !== local) {
        const actions = el("div", "mc-actions");
        actions.append(
          action(
            host.status === "online" ? t("进入", "Open") : t("连接", "Connect"),
            () => travel(host, { type: "switch" }),
            "gold",
          ),
        );
        if (host.status === "online" && data?.control)
          actions.append(action(title("new"), () => travel(host, { type: "new" })));
        const login = el("a", "mc-action", t("登录站点", "Site sign-in"));
        login.href = (host.site || location.origin) + "/";
        login.target = "_blank";
        login.rel = "noopener noreferrer";
        actions.append(login);
        block.append(actions);
      }
      content.append(block);
    }
    if (o.demo) {
      note(content, t("离线演示使用示例会话，不会连接电脑。", "The offline demo uses sample sessions only."));
      return;
    }
    groupTitle(content, t("添加另一台电脑", "Add a computer"));
    note(
      content,
      t(
        "在主入口的电脑上运行第一行，将示例网址和名称换成目标电脑。再到目标电脑运行第二行。",
        "Run the first command on the main computer with the target URL and name. Run the second on the target.",
      ),
    );
    const here = location.protocol === "https:" ? location.origin : "https://main.example.com";
    const cli = el(
      "pre",
      "mc-command",
      "./omp-pocket hosts add https://office.example.com Office\n./omp-pocket hosts allow " + here,
    );
    content.append(cli);
    note(
      content,
      t(
        "刷新主入口后，先登录目标站点，再点「连接」，在目标电脑核对编号。每台主机单独信任。",
        "Reload the main site, sign in to the target, then connect and verify the code on that computer. Each pairing is separate.",
      ),
    );
    content.append(
      action(t("重新载入列表", "Reload host list"), async () => {
        if (await o.canSwitch()) location.reload();
        else toast(t("请先保存草稿和附件。", "Save your drafts and attachments first."));
      }),
    );
  }
  // A computer with an older Pocket lets a single device act, and this is not the one.
  function unavailable() {
    if (o.catalog().client?.control === false && local.status === "online")
      content.append(link(t("改由这台设备操作", "Use this device instead"), "phoneIcon", () => go("tasks")));
    else note(content, t("正在检查主机连接。", "Checking the host connection."));
  }
  function create() {
    const list = [local, ...others()];
    groupTitle(content, t("选择执行主机", "Run on"));
    for (const host of list) content.append(drawMachine(host, true));
    // Choosing another computer never sends /new. Confirm within its own shell.
    for (const [idx, b] of Array.from(content.querySelectorAll<HTMLButtonElement>(".mc-machine")).entries()) {
      b.onclick = () => {
        if (list[idx] !== local) travel(list[idx], { type: "new" });
      };
    }
    if (!local.board?.host.control) {
      unavailable();
      return;
    }
    const native = local.board.host.native;
    groupTitle(content, t("任务名称", "Task name"));
    const alias = el("input", "mc-search");
    alias.maxLength = 34;
    alias.type = "text";
    alias.value = createdTitle;
    alias.oninput = () => {
      createdTitle = alias.value;
    };
    alias.placeholder = t("可选，例如「回归测试」", "Optional, e.g. Release checks");
    alias.setAttribute("aria-label", title("new"));
    content.append(alias);
    const enter = (kind: "default" | "isolated") => {
      const name = alias.value.trim();
      if (name && !/^[\p{L}\p{N} _·().-]{1,34}$/u.test(name)) {
        toast(
          t(
            "请用 1–34 个文字、数字、空格或常用标点。",
            "Use 1–34 letters, numbers, spaces or simple punctuation.",
          ),
        );
        return;
      }
      hide();
      o.create(kind, name);
    };
    content.append(
      link(
        native ? t("新建原生会话", "New native session") : t("新建独立工作区", "New workspace"),
        "plus",
        () => enter("default"),
        hostLabel(local) +
          " · " +
          (native
            ? t("沿用主机 OMP 权限", "Uses this host’s OMP permissions")
            : t("仅工作区工具 · YOLO", "Workspace tools · YOLO")),
      ),
    );
    if (native) {
      content.append(
        link(
          t("从项目新建", "Start in a project"),
          "folder",
          () => go("projects"),
          t("选择本机已登记的项目", "Use a registered folder"),
        ),
      );
      if (o.demo || ((o.catalog().version ?? 0) >= 22 && selected()?.control))
        content.append(
          link(
            t("项目材料", "Materials"),
            "documents",
            () => go("materials"),
            t("先归档，再决定何时使用", "Collect files without starting a session"),
          ),
        );
      content.append(
        link(
          t("改用独立工作区", "Use a separate workspace"),
          "shellIcon",
          () => enter("isolated"),
          t("仅工作区工具 · YOLO", "Workspace tools · YOLO"),
        ),
      );
    }
    note(
      content,
      t(
        "创建后再输入具体任务，模型调用可能产生费用。",
        "Enter instructions after creating the session. Model use may incur charges.",
      ),
    );
  }
  function records() {
    const version = page?.revision;
    if (o.demo) {
      note(
        content,
        t(
          "离线演示不会保存任务。连接主机后，可在这里核对待发内容和回执。",
          "The demo does not save tasks. Connect to a host to review queued work and receipts.",
        ),
      );
      return;
    }
    if (!selected()?.control) {
      unavailable();
      return;
    }
    if (!page) {
      note(content, busy ? t("读取中…", "Loading…") : t("读取失败，请刷新。", "Refresh to retry."));
      return;
    }
    if (page.unavailable) {
      note(
        content,
        t(
          "主机记录不可用，请检查数据目录。为避免重复，未重新投递。",
          "Check host storage. No commands have been repeated.",
        ),
      );
      return;
    }
    const all = page.items;
    if (!all.length) {
      note(content, t("近 7 天没有手机任务记录。", "No mobile tasks in the past seven days."));
      return;
    }
    const needed = all.filter(
      (x) =>
        x.state === "uncertain" ||
        x.state === "unsent" ||
        (x.state === "held" && !x.attached) ||
        x.state === "failed" ||
        x.state === "stopped",
    );
    const show = all.find((x) => x.id === selectedTask);
    if (show) {
      const q = show;
      content.append(
        action(t("返回记录", "Back to records"), () => {
          selectedTask = "";
          draw();
        }),
      );
      groupTitle(content, q.label);
      note(
        content,
        hostLabel(local) + " · " + phaseLabel(q.state) + " · " + when(q.created) + " · #" + q.id.slice(0, 8),
      );
      if (q.history?.events.length)
        content.append(
          historyList(
            q.history,
            q.ticket ? o.catalog().library?.completed.find((v) => v.id === q.ticket) : undefined,
          ),
        );
      if (q.state === "uncertain")
        note(
          content,
          t(
            "指令可能已执行。先核对原会话和实际成果。系统不会自动重发。",
            "Work may have run. Verify the original session and files first. No automatic retry.",
          ),
        );
      if (q.text && (q.state !== "held" || q.attached)) content.append(el("pre", "mc-command", q.text));
      const repair = async (kind: "discard" | "restore") => {
        const client = selected();
        if (!client?.control || !version || busy) return;
        const view = shown;
        busy = true;
        try {
          await o.ask({
            op: "recover",
            kind,
            id: kind === "discard" ? q.id : q.group!,
            revision: version,
            epoch: client.epoch,
            room: kind === "restore" ? q.room! : "",
          });
          if (view !== shown) return;
          if (kind === "restore" && q.room) {
            hide();
            o.select(q.room);
            toast(
              t("已恢复为暂停队列，核对后再继续。", "Restored and paused. Review the queue before resuming."),
            );
          } else {
            selectedTask = "";
            busy = false;
            await refresh(true);
          }
        } catch {
          if (view === shown) {
            toast(
              t("记录或会话已变化，请刷新核对。", "The session or record changed. Refresh and check again."),
            );
          }
        } finally {
          if (view === shown) busy = false;
        }
      };
      if (q.state === "held" && !q.attached && q.group) {
        const queue = all.filter((x) => x.group === q.group).sort((a, b) => a.order! - b.order!);
        groupTitle(content, t("原队列", "Original queue"), queue.length);
        for (const [i, x] of queue.entries())
          content.append(el("p", "mc-queue-line", String(i + 1) + ". " + x.text));
        if (q.room)
          content.append(
            link(
              t("恢复到原会话并暂停", "Restore as paused"),
              "returnIcon",
              () => void repair("restore"),
              t("需原会话空闲，不会自动执行", "Requires idle session. Nothing runs yet."),
            ),
          );
      }
      if (q.ticket && o.catalog().library?.completed.some((x) => x.id === q.ticket))
        content.append(
          link(t("查看结果", "View result"), "documents", () => land({ type: "task", id: q.ticket })),
        );
      if (q.room) {
        content.append(
          link(t("查看原会话", "View original session"), "shellIcon", () =>
            land({ type: "session", id: q.room }),
          ),
        );
        if (q.state === "held" && q.attached)
          content.append(
            link(t("查看待发队列", "Review queue"), "list", () => {
              hide();
              o.select(q.room!);
              o.open("queue");
            }),
          );
        if (q.text && ["failed", "stopped", "uncertain", "unsent"].includes(q.state))
          content.append(
            link(
              t("取回为草稿", "Recover as draft"),
              "returnIcon",
              () => {
                if (o.recover(q.room!, q.text!)) {
                  hide();
                  toast(t("草稿已恢复，请核对后发送。", "Draft restored. Review before sending."));
                }
              },
              t("不会直接发送", "Does not send"),
            ),
          );
      } else if (q.state !== "finished") {
        note(
          content,
          t(
            "先接续原会话，再回这里恢复。手动分享的窗口需在电脑重新分享。",
            "Resume the same session first. Re-share manually linked windows from the host.",
          ),
        );
        content.append(link(t("查看已存会话", "View saved sessions"), "clock", () => go("sessions")));
      }
      if (q.text)
        content.append(
          link(t("复制文字", "Copy text"), "copy", async () => {
            try {
              await navigator.clipboard.writeText(q.text!);
              toast(t("已复制", "Copied"));
            } catch {
              toast(t("请长按文字复制。", "Touch and hold to copy."));
            }
          }),
        );
      if (!q.attached || ["failed", "uncertain", "stopped", "finished", "unsent"].includes(q.state)) {
        const remove = action(
          t("移除此条记录", "Remove this record"),
          () => {
            remove.textContent = t("确认移除", "Confirm removal");
            remove.onclick = () => void repair("discard");
          },
          "warn",
        );
        content.append(remove);
      }
      return;
    }
    const showAll = (items: Checkpoint[]) => {
      for (const q of items) {
        const b = link(
          q.label,
          q.state === "uncertain" ? "warningMark" : q.state === "held" ? "clock" : "shellIcon",
          () => {
            selectedTask = q.id;
            draw();
            main.scrollTop = 0;
          },
          [
            phaseLabel(q.state),
            when(q.created),
            q.steps ? amount(q.steps, "步", "step") : "",
            "#" + q.id.slice(0, 8),
          ]
            .filter(Boolean)
            .join(" · "),
        );
        b.dataset.record = q.id;
        content.append(b);
      }
    };
    if (needed.length) {
      groupTitle(content, t("需要核对", "Check first"), needed.length);
      showAll(needed);
    }
    const old = all.filter((x) => !needed.includes(x));
    if (old.length) {
      groupTitle(content, t("近 7 天", "Last 7 days"), old.length);
      showAll(old);
    }
    note(
      content,
      t(
        "记录仅限原设备。重启后未发队列保持暂停，附件和工具权限不会被转移。",
        "For this device only. Held messages stay paused after restart. Attachments and permissions stay put.",
      ),
    );
  }
  async function refresh(force = false) {
    if (tab === "team") return team.load(force);
    if (!active || (busy && !force)) return;
    if (
      !force &&
      (document.hidden || ["new", "settings", "work"].includes(tab) || find === document.activeElement)
    )
      return;
    const gen = ++shown;
    const current = selected();
    busy = true;
    clearTimeout(timer);
    refreshBtn.setAttribute("aria-busy", "true");
    if (tab === "hub") {
      try {
        await hub.load(force);
      } finally {
        if (active && gen === shown) {
          busy = false;
          lastUpdate = Date.now();
          refreshBtn.removeAttribute("aria-busy");
          paint();
          timer = window.setTimeout(tick, 12000);
        }
      }
      return;
    }
    const pinned = tab === "home" ? hub.load(force) : undefined;
    const fetchOne = async (h: Machine) => {
      let result: HostBoard | undefined;
      try {
        if (h === local) {
          if (o.offline()) throw Error("offline");
          if (o.demo || (o.catalog().version ?? 0) < 20) result = localBoard(o.rooms(), o.catalog(), o.demo);
          else result = await o.ask({ op: "board" });
          // Only refresh the local count while Home is visible. Files stay
          // on the host until a controller deliberately opens the folder.
          if (
            (force || !intake || Date.now() - checkedIntake >= 11500) &&
            !document.hidden &&
            tab === "home" &&
            current?.control &&
            result?.host.native &&
            result.host.control &&
            !o.demo &&
            (o.catalog().version ?? 0) >= 22
          ) {
            const report: IntakeStatus = await o
              .ask({ op: "intakeCount", epoch: current.epoch })
              .catch(() => ({ count: 0, failed: true }));
            if (active && gen === shown && selected()?.epoch === current.epoch && selected()?.control) {
              checkedIntake = Date.now();
              intake =
                report && Number.isSafeInteger(report.count) && report.count >= 0
                  ? report
                  : { count: 0, failed: true };
            }
          }
        } else result = await readBoard(h.site);
        if (!result?.host || !Array.isArray(result.items)) result = undefined;
        if (
          result?.host.control &&
          h === local &&
          tab === "home" &&
          current &&
          result.items.some((i) => i.state === "question" || (i.unread && i.files === 1))
        ) {
          // Read short details only when the page opens the active
          // task list. Never poll document names or question text across hosts.
          const hints = (await o.ask({ op: "inbox", epoch: current.epoch }).catch(() => undefined)) as
            | InboxHints
            | undefined;
          if (hints)
            for (const i of result.items) {
              if (i.state === "question")
                i.topic = hints.questions.find((v) => v.room === i.room && v.key === i.waitingKey)?.title;
              if (i.files === 1 && i.unread) i.topic = hints.filenames[i.id];
            }
        }
        if (gen !== shown || !active) return;
        h.status = result ? "online" : "login";
        h.board = result;
        if (Date.now() - touched > 60_000) held.delete(h);
        const codex = codexOf(h);
        if (codex) held.set(h, codex.rows);
        else held.delete(h);
        h.seen = Date.now();
      } catch {
        if (gen !== shown || !active) return;
        h.status = "offline";
        h.board = undefined;
        held.delete(h);
      }
      if (gen !== shown || !active) return;
      if (
        (h === local || tab !== "new" || !createdTitle) &&
        !(tab === "new" && content.contains(document.activeElement))
      )
        paint();
    };
    let work: Promise<void> | undefined;
    if (tab === "work" && current?.control && !o.demo)
      work = o
        .ask({ op: "work", epoch: current.epoch })
        .then((d) => {
          if (active && gen === shown) page = d;
        })
        .catch(() => {
          if (gen === shown) page = undefined;
        });
    // Receipts belong only to this paired device and host. Opening or
    // refreshing Recovery must not poll unrelated hosts.
    if (tab === "work") await Promise.all([fetchOne(local), work]);
    else await Promise.all([fetchOne(local), ...others().map(fetchOne), work, pinned]);
    if (gen !== shown || !active) return;
    lastUpdate = Date.now();
    busy = false;
    refreshBtn.removeAttribute("aria-busy");
    if (tab !== "new") paint();
    timer = window.setTimeout(tick, 12000);
  }
  function tick() {
    if (!active || document.hidden) return;
    if (busy || ["new", "settings", "work"].includes(tab) || find === document.activeElement) {
      timer = window.setTimeout(tick, 12000);
      return;
    }
    void refresh();
  }
  let reconnectWork = false;
  function sync() {
    path.sync();
    const c = selected(),
      now = c?.id + "." + c?.epoch + "." + c?.control;
    const h = siteName(activeSite) || (activeSite ? new URL(activeSite).hostname : location.hostname);
    identity.hidden = peers.length === 0;
    if (!identity.hidden) identity.textContent = h;
    pickup.hidden =
      o.demo || !c?.control || !o.current() || o.current()?.lab || o.current()?.access !== "control";
    const hubChanged = hub.reconcile();
    if ((epoch !== now || o.offline()) && epoch !== undefined) {
      path.stopRestore();
      search = find.value = "";
      expanded.clear();
    }
    if (hubChanged && active && epoch === now && (tab === "hub" || tab === "home")) {
      paint();
      if (!o.offline()) void refresh(true);
    }
    if (epoch !== now) {
      epoch = now;
      intake = undefined;
      team.reset();
      local.board = undefined;
      held.delete(local);
      page = undefined;
      if (active) paint();
      if (active) {
        selectedTask = "";
        void refresh(true);
      }
    }
    if (!active) return;
    if (o.offline()) {
      local.board = undefined;
      held.delete(local);
      o.seen.again();
      local.status = "offline";
      reconnectWork = tab === "work";
      page = undefined;
      paint();
      return;
    }
    if (reconnectWork) {
      reconnectWork = false;
      if (tab === "work" && !busy) {
        void refresh(true);
        return;
      }
    }
    if (tab === "team" && team.rejoin()) {
      local.status = "online";
      paint();
      return;
    }
    const key = JSON.stringify([
      o
        .rooms()
        .map((s) => [
          s.id,
          s.working,
          s.waiting,
          s.asks,
          s.queue?.revision,
          s.progress?.steps,
          s.agentTick,
          s.alias,
          s.now?.step?.n,
          s.now?.said?.at,
        ]),
      o.catalog().library?.completed.map((c) => [c.id, c.unread]),
      o.catalog().library?.waiting,
      o.catalog().library?.waitingUnreadable,
      tab === "hub" ? o.catalog().catalogId : undefined,
    ]);
    if (key !== signature) {
      signature = key;
      clearTimeout(delayed);
      delayed = window.setTimeout(
        () => {
          if (active && !busy) void refresh();
        },
        Math.max(180, 1600 - (Date.now() - lastUpdate)),
      );
    }
  }
  $("statusHome").onclick =
    opener.onclick =
    brand.onclick =
    viaInfo.onclick =
    homePrompt.onclick =
      () => show();
  pickup.onclick = () => go("pickup");
  labels();
  onLanguageChange(() => {
    held.clear();
    labels();
    if (active) paint();
  });
  document.addEventListener("visibilitychange", () => {
    held.clear();
    touch();
    if (active && !document.hidden) {
      checkedIntake = 0;
      tick();
    }
  });
  window.addEventListener(
    "keydown",
    (e) => {
      if (!active || document.querySelector("dialog[open]")) return;
      if (e.key === "Escape" && !e.isComposing) {
        e.preventDefault();
        if (tab === "hub" && hub.back()) return;
        if (tab !== "team" || !team.back()) hide();
      }
      if (tab === "hub") hub.searchKey(e);
      if (!e.isComposing) e.stopPropagation();
    },
    true,
  );
  return {
    show,
    hide,
    sync,
    land,
    wipe,
    visible: () => active,
    launchFromHub: (key: string, project?: string) => {
      if (!active || tab !== "hub") return;
      const receive = path.launch(key, project);
      hide();
      return receive;
    },
    followInbox: path.openInbox,
    inboxLayout: path.align,
    returnToList: path.back,
    nextItem: path.next,
    clearPath: path.cancel,
    canReturn: path.available,
    canAdvance: path.canAdvance,
    hub: (target?: HubTarget) => show("hub", target),
    refreshHub: () => {
      if (active && tab === "hub") void refresh(true);
    },
    inHub: () => active && tab === "hub",
  };
}
