import { hubVersion, type HubProject, type HubIndex } from "../src/project-hub.ts";
import type { DashboardItem } from "../src/work-items.ts";
import type { MacRecord } from "../src/commands.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Auxiliary } from "./center.ts";
import { roomRef, type InboxHints } from "../src/shared.ts";
import { scoped } from "./sites.ts";
import { el, glyph } from "./render.ts";
import { isEnglish, hostName, uiLocale } from "./locale.ts";
import {
  type ProjectGroup,
  projectGroups,
  projectSearch,
  projectMatches,
  normalize,
  waiting,
  working,
  readProjectPins,
} from "./hub-model.ts";

export type HubPanel = "launch" | "materials" | "create";
export type HubTarget = { id?: string; text?: string; current?: boolean };
type Lane = "summary" | "sessions" | "results";
export type HubPlace = {
  id: string;
  name: string;
  query: string;
  lane: Lane;
  limit: number;
  listTop: number;
};
type Context = {
  demo: boolean;
  offline: () => boolean;
  rooms: () => Room[];
  current: () => Room | undefined;
  catalog: () => Catalog;
  ask: (q: Auxiliary) => Promise<any>;
  jobs: () => DashboardItem[];
  visible: () => boolean;
  didLayout: () => void;
  home: () => boolean;
  open: (target?: HubTarget) => void;
  refresh: () => void;
  panel: (action: HubPanel, id?: string) => void;
  pick: (r: MacRecord) => void;
  row: (i: DashboardItem) => HTMLButtonElement;
  fallback: () => void;
  claim: () => void;
  share: () => void;
};
const t = (zh: string, en: string) => (isEnglish() ? en : zh);
const count = (n: number, zh: string, en: string) =>
  isEnglish() ? n + " " + en + (n === 1 ? "" : "s") : n + " " + zh;
const time = (v: number) => {
  const d = new Date(v);
  return v && !isNaN(d.getTime())
    ? d.toDateString() === new Date().toDateString()
      ? d.toLocaleTimeString(uiLocale(), { hour: "2-digit", minute: "2-digit", hour12: false })
      : d.toLocaleDateString(uiLocale(), { month: "short", day: "numeric" })
    : "";
};
function button(style: string, act: () => void, name?: string, icon?: string) {
  const b = el("button", style);
  b.type = "button";
  b.onclick = act;
  if (icon) b.append(glyph(icon));
  if (name) b.append(el("span", "", name));
  return b;
}
const note = (text: string) => el("p", "hub-note", text);
function materialLabel(p: HubProject) {
  return p.materials
    ? count(p.materials.items, "份材料", "material")
    : t("材料暂不可读", "Materials unavailable");
}
const sessionCount = (g: ProjectGroup) => g.live.length + g.saved.length;
function subtitle(g: ProjectGroup) {
  if (!g.source.available) return t("目录有变化，请在电脑上核对", "Check this folder on the host");
  const running = g.live.filter(working).length;
  return (
    [
      g.attention.length
        ? t(g.attention.length + " 项待处理", g.attention.length + " to review")
        : running
          ? t(running + " 项进行中", running + " running")
          : "",
      sessionCount(g) ? count(sessionCount(g), "条会话", "session") : "",
      g.source.materials?.items === 0 ? "" : materialLabel(g.source),
    ]
      .filter(Boolean)
      .join(" · ") || t("空项目", "Empty project")
  );
}
export function projectHub(o: Context) {
  const part = el("div", "hub"),
    browser = el("section", "hub-browser"),
    detail = el("section", "hub-detail"),
    projects = el("div", "hub-projects"),
    searchBox = el("div", "hub-search"),
    search = el("input", ""),
    heading = el("div", "hub-heading"),
    projectHeading = el("h2", ""),
    body = el("div", "hub-body"),
    titleBar = el("div", "hub-titlebar"),
    strip = el("div", "hub-strip"),
    tabs = el("div", "hub-tabs"),
    banner = el("p", "hub-banner");
  const pinsKey = () => scoped("pocket-pinned-projects-v1." + (o.catalog().client?.id ?? ""));
  const state = () =>
    [
      o.catalog().client?.id,
      o.catalog().client?.epoch,
      o.catalog().client?.control,
      o.catalog().nativeNew,
      o.catalog().version,
      o.offline(),
    ].join(".");
  const supported = () => o.demo || (o.catalog().version ?? 0) >= hubVersion;
  const control = () => o.demo || !!o.catalog().client?.control;
  const native = () => o.demo || !!o.catalog().nativeNew;
  const allowed = () => control() && native() && supported() && !o.offline();
  let roster = "";
  let scope = "",
    data: HubProject[] | undefined,
    generation = 0,
    lastRead = 0,
    loaded = false;
  let browsing = false;
  let selected = "",
    desired: HubTarget | undefined,
    lane: Lane = "summary",
    filter = "",
    limit = 30,
    pins: string[] = [];
  let groups: ProjectGroup[] = [],
    failed = false,
    prior = "",
    detailStamp = "",
    composing = false;
  let headings: InboxHints | undefined,
    hintKey = "",
    viewKey = "",
    headingsRead = 0;
  function forgetHints() {
    headings = undefined;
    hintKey = "";
    headingsRead++;
  }
  function collectHints(g: ProjectGroup) {
    if (!selected || selected !== g.source.id || !o.visible() || document.hidden) {
      if (hintKey) forgetHints();
      return;
    }
    const ids = g.live.filter((i) => i.state === "question").map((i) => [i.room, i.waitingKey]);
    const files = g.results
      .filter((i) => i.files === 1)
      .map((i) => [i.id, o.catalog().library?.outputs?.[i.room]?.stamp]);
    const key = JSON.stringify([selected, ids, files, isEnglish()]);
    if (key === hintKey) return;
    forgetHints();
    hintKey = key;
    if (!files.length && !ids.length) return;
    const call = headingsRead;
    void o
      .ask({ op: "projectHeadings", project: selected, epoch: o.catalog().client?.epoch ?? 0 })
      .then((value) => {
        if (
          call !== headingsRead ||
          key !== hintKey ||
          !o.visible() ||
          !allowed() ||
          scope !== state() ||
          selected !== g.source.id
        )
          return;
        if (!Array.isArray(value?.questions) || !value?.filenames) return;
        headings = value;
        render();
      })
      .catch(() => {
        /* The session and result links still work without a heading. */
      });
  }
  const projectTitle = el("h2", "");
  projectTitle.tabIndex = -1;
  projectTitle.id = "hubTitle";
  part.id = "projectHub";
  search.type = "search";
  search.autocomplete = "off";
  search.setAttribute("autocapitalize", "off");
  searchBox.append(glyph("search"), search);
  // A selection can remain visible next to a search field on a wide
  // screen. After a fold, keep the active list until a row is chosen.
  // Do not switch on blur: it can precede the tap on the desired row.
  search.onfocus = () => {
    browsing = true;
    part.classList.remove("hub-chosen");
  };
  search.oninput = () => {
    filter = normalize(search.value);
    projects.scrollTop = 0;
    if (selected && !groups.some((g) => g.source.id === selected && projectSearch(g, filter))) selected = "";
    render();
  };
  search.addEventListener("compositionstart", () => {
    composing = true;
  });
  search.addEventListener("compositionend", () => {
    composing = false;
    filter = normalize(search.value);
    render();
  });
  function searchKey(e: KeyboardEvent) {
    if (e.target !== search || e.isComposing || composing) return;
    if (e.key === "Enter") {
      const matches = groups.filter((x) => x.source.available && projectSearch(x, filter));
      if (matches.length === 1) {
        e.preventDefault();
        choose(matches[0].source.id);
      }
    }
  }
  banner.setAttribute("role", "status");
  banner.hidden = true;
  tabs.setAttribute("role", "group");
  const add = button("hub-text hub-add", () => o.panel("create"), undefined, "plus");
  const addText = el("span", "");
  add.append(addText);
  heading.append(projectHeading, add);
  browser.append(heading, searchBox, projects);
  detail.setAttribute("aria-labelledby", projectTitle.id);
  detail.append(titleBar, strip, tabs, body);
  part.append(browser, detail, banner);
  function readPins() {
    if (o.demo) return;
    try {
      pins = readProjectPins(localStorage.getItem(pinsKey()));
    } catch {
      pins = [];
    }
  }
  function clear() {
    generation++;
    forgetHints();
    viewKey = "";
    data = undefined;
    groups = [];
    selected = filter = search.value = prior = detailStamp = "";
    desired = undefined;
    restoredTop = undefined;
    loaded = failed = composing = browsing = false;
    lane = "summary";
    limit = 30;
    lastRead = 0;
    for (const el of [titleBar, projects, body, strip, tabs]) el.replaceChildren();
    projectTitle.textContent = banner.textContent = "";
    part.remove();
  }
  function reconcile() {
    const now = state();
    if (scope === now) return false;
    clear();
    scope = now;
    if (!o.demo) {
      pins = [];
      if (allowed()) readPins();
    }
    return true;
  }
  let restoredTop: number | undefined;
  function enter(target: HubTarget = {}, place?: HubPlace) {
    reconcile();
    browsing = false;
    desired = target;
    viewKey = "";
    notice("");
    selected = filter = search.value = "";
    lane = "summary";
    limit = 30;
    prior = detailStamp = "";
    projects.scrollTop = body.scrollTop = detail.scrollTop = 0;
    restoredTop = place?.listTop;
    if (place) {
      prior = place.id;
      desired = { id: place.id };
      lane = place.lane;
      limit = place.limit;
      search.value = place.query;
      filter = normalize(search.value);
    }
    data = undefined;
    groups = [];
    failed = false;
    loaded = false;
    lastRead = 0;
  }
  function sort() {
    const c = o.catalog();
    groups = projectGroups(data ?? [], o.jobs(), c.desktop ?? [], c.library?.marks ?? {}, o.demo);
    if (!data) return;
    if (desired) {
      const target = desired;
      desired = undefined;
      const term = normalize(target.text || "");
      const ref = roomRef(o.current());
      const same = groups.filter(
        (g) =>
          g.source.available &&
          (term
            ? normalize(g.source.name) === term
            : target.id
              ? target.id === g.source.id
              : target.current &&
                ref &&
                (g.live.some((i) => i.ref === ref) || g.results.some((i) => i.ref === ref))),
      );
      if (same.length === 1) selected = same[0].source.id;
      else if (term) {
        search.value = target.text!.trim();
        filter = term;
      } else if (target.id) notice(t("项目已变化，请重新选择。", "Project changed. Choose it again."));
    }
    if (selected && !groups.some((g) => g.source.id === selected && g.source.available)) {
      selected = "";
      lane = "summary";
      notice(t("项目已移除或目录已变化。", "Project removed or folder changed."));
    }
  }
  // Only an open project view or explicitly pinned shortcuts on local
  // Home need this query. It never fans out to secondary hosts.
  async function load(force = false) {
    reconcile();
    if (!allowed() || (!o.visible() && !(o.home() && pins.length))) return;
    // An exit invalidates the host catalog. A saved row may arrive
    // before the next timer, so do not bind it against old membership.
    const membership = JSON.stringify([
      o.rooms().map((r) => r.info?.macKey),
      o.catalog().desktop?.map((r) => [r.key, r.state]),
    ]);
    if (!force && loaded && membership === roster && Date.now() - lastRead < 11000) return;
    const rev = ++generation,
      token = state();
    if (force) forgetHints();
    const valid = () => generation === rev && state() === token && allowed() && (o.visible() || o.home());
    try {
      const result = (await o.ask({ op: "projectHub", epoch: o.catalog().client?.epoch ?? 0 })) as HubIndex;
      if (!valid()) return;
      if (!Array.isArray(result?.projects)) throw Error("index");
      data = result.projects;
      roster = membership;
      failed = false;
      // A removed registration may be re-added with a different identity.
      // Never restore a pin by matching the old display name.
      pins = pins.filter((id) => data!.some((x) => x.id === id));
    } catch {
      if (valid()) {
        data = undefined;
        groups = [];
        failed = true;
        roster = membership;
      }
    } finally {
      if (valid()) {
        loaded = true;
        lastRead = Date.now();
      }
    }
  }
  const notice = (s: string) => {
    banner.textContent = s;
    banner.hidden = !s;
  };
  function togglePin(id: string) {
    if (!allowed() || state() !== scope || !o.visible()) return;
    if (!pins.includes(id) && pins.length >= 3) {
      notice(t("最多固定 3 个项目。请先取消一个。", "Unpin a project first. Home holds up to three."));
      return;
    }
    browsing = false;
    selected = id;
    pins = pins.includes(id) ? pins.filter((key) => key !== id) : [id, ...pins];
    if (!o.demo)
      try {
        localStorage.setItem(pinsKey(), JSON.stringify(pins));
      } catch {
        notice(
          t("浏览器存储不可用，本次打开期间有效。", "Storage is unavailable. Pins last for this visit."),
        );
        render();
        return;
      }
    notice("");
    render();
    titleBar.querySelector<HTMLButtonElement>(".hub-pin")?.focus({ preventScroll: true });
  }
  function choose(id: string) {
    if (!o.visible() || !allowed() || scope !== state()) return;
    browsing = false;
    selected = id;
    lane = "summary";
    limit = 30;
    search.blur();
    notice("");
    render();
    body.scrollTop = 0;
    projectTitle.focus({ preventScroll: true });
  }
  function back() {
    if (!o.visible()) return false;
    if (filter && document.activeElement === search) {
      filter = search.value = "";
      render();
      return true;
    }
    if (!selected) return false;
    const id = selected;
    selected = "";
    lane = "summary";
    notice("");
    render();
    const target = Array.from(projects.querySelectorAll<HTMLButtonElement>("[data-hub-project]")).find(
      (b) => b.dataset.hubProject === id,
    );
    target?.focus({ preventScroll: true });
    return true;
  }
  function projectButton(g: ProjectGroup, visibleId?: string) {
    const p = g.source,
      pinned = pins.includes(p.id);
    const b = button("hub-project", () => choose(p.id));
    const label = el("span", "hub-label");
    const matches = projectMatches(g, filter);
    const hint =
      matches === g
        ? subtitle(g)
        : (matches.live[0]?.title ?? matches.saved[0]?.alias ?? matches.results[0]?.title ?? subtitle(g));
    label.append(el("strong", "", p.name), el("small", "", hint));
    b.append(glyph(pinned ? "pin" : "folder"), label);
    if (g.last) b.append(el("time", "", time(g.last)));
    b.dataset.hubProject = p.id;
    b.setAttribute("aria-label", [p.name, hint].join(" · "));
    b.setAttribute("aria-pressed", String(visibleId === p.id));
    if (g.attention.length) b.classList.add("needs-attention");
    b.disabled = !p.available;
    return b;
  }
  function drawList(visibleId?: string) {
    const y = projects.scrollTop;
    projects.replaceChildren();
    const list = groups.filter((g) => projectSearch(g, filter));
    const fixed = pins
      .map((id) => list.find((g) => g.source.id === id))
      .filter((g): g is ProjectGroup => !!g);
    const rest = list.filter((g) => !fixed.includes(g));
    function section(label: string, rows: ProjectGroup[]) {
      if (!rows.length) return;
      if (label) projects.append(el("h3", "", label));
      for (const g of rows) projects.append(projectButton(g, visibleId));
    }
    section(t("已固定", "Pinned"), fixed);
    section(fixed.length ? t("其他项目", "More projects") : "", rest);
    if (!list.length && groups.length)
      projects.append(
        note(t("没有匹配的项目或会话。", "No matching projects or sessions.")),
        button(
          "hub-text",
          () => {
            filter = search.value = "";
            render();
            search.focus();
          },
          t("清除搜索", "Clear search"),
        ),
      );
    if (!groups.length) {
      projects.append(
        note(
          t(
            "手机可以新建空项目。已有目录请在电脑上登记。",
            "Create an empty project here. Register existing folders on your computer.",
          ),
        ),
        el("code", "hub-cli", "./omp-pocket project add ~/Projects/App"),
      );
    }
    projects.scrollTop = y;
  }
  function navigate(next: Lane) {
    browsing = false;
    lane = next;
    limit = 30;
    detailStamp = "";
    render();
    body.scrollTop = 0;
    tabs.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
  }
  function rowOf(i: DashboardItem) {
    const topic =
      i.state === "question"
        ? headings?.questions.find((q) => q.room === i.room && q.key === i.waitingKey)?.title
        : i.files === 1 && i.state === "finished"
          ? headings?.filenames[i.id]
          : undefined;
    const b = o.row({ ...i, project: undefined, topic });
    b.dataset.hubJob = i.id;
    return b;
  }
  function savedItem(record: MacRecord) {
    const hint = {
      saved: t("历史 · 先预览", "Saved · Preview first"),
      held: t("在电脑上分享", "Share from computer"),
      missing: t("目录不可用", "Folder unavailable"),
      unverified: t("状态待核对", "Check status"),
      live: t("已在线 · 接入", "Running · Connect"),
      view: t("只读", "Read only"),
    }[record.state];
    const b = button("mc-row hub-saved", () => o.pick(record));
    b.disabled = record.state === "missing";
    b.dataset.hubRecord = record.key;
    b.dataset.pathRow = "saved:" + record.key;
    const sign = el("span", "mc-sign"),
      label = el("span", "mc-label"),
      right = el("span", "mc-when");
    sign.append(glyph(record.state === "saved" ? "clock" : "pc"));
    label.append(el("strong", "", record.alias), el("small", "", hint));
    if (record.last) right.append(el("time", "", time(record.last)));
    b.append(sign, label, right, glyph("right"));
    return b;
  }
  function drawDetail(project: ProjectGroup) {
    const g = projectMatches(project, filter);
    const p = g.source;
    const pinned = pins.includes(p.id),
      y = body.scrollTop;
    const pinLabel = pinned ? t("取消固定", "Unpin from Home") : t("固定到首页", "Pin to Home");
    const pin = button("hub-pin", () => togglePin(p.id), undefined, "pin");
    pin.setAttribute("aria-pressed", String(pinned));
    pin.setAttribute("aria-label", pinLabel);
    pin.title = pinLabel;
    const all = button("hub-back", () => back(), undefined, "leftArrow");
    all.setAttribute("aria-label", t("返回全部项目", "All projects"));
    all.title = all.getAttribute("aria-label")!;
    projectTitle.textContent = p.name;
    projectTitle.title = p.name;
    titleBar.replaceChildren(all, projectTitle, pin);
    const materials = button("hub-shelf", () => o.panel("materials", p.id), undefined, "documents");
    const info = el("span", "hub-label");
    const v = p.materials;
    const versions = v && v.versions > v.items ? count(v.versions, "个版本", "version") : "";
    const hint =
      v && !v.items
        ? t("加文件或摘录", "Add files or notes")
        : [materialLabel(p), versions, v?.updated ? time(v.updated) : ""].filter(Boolean).join(" · ");
    info.append(el("strong", "", t("项目材料", "Materials")), el("small", "", hint));
    materials.append(info, glyph("right"));
    const start = button("hub-launch", () => o.panel("launch", p.id), t("新建会话", "New session"), "plus");
    strip.replaceChildren(materials, start);
    tabs.replaceChildren();
    tabs.setAttribute("aria-label", t("项目内容", "Project views"));
    for (const [key, text, n] of [
      ["summary", t("概览", "Overview"), 0],
      ["sessions", t("会话", "Sessions"), sessionCount(g)],
      ["results", t("成果", "Results"), g.results.length],
    ] as const) {
      const b = button("hub-tab", () => navigate(key), text);
      if (n) b.append(el("small", "", String(n)));
      b.dataset.lane = key;
      b.setAttribute("aria-pressed", String(lane === key));
      tabs.append(b);
    }
    const topic = JSON.stringify([g, lane, limit, filter, isEnglish(), headings]);
    if (topic === detailStamp) return;
    detailStamp = topic;
    body.replaceChildren();
    if (g !== project) {
      const match = el("div", "hub-match");
      match.append(
        el("span", "", t("匹配「" + search.value.trim() + "」", "Matching “" + search.value.trim() + "”")),
        button(
          "hub-all",
          () => {
            browsing = false;
            selected = p.id;
            filter = search.value = "";
            render();
            body.scrollTop = 0;
          },
          t("清除搜索", "Clear search"),
        ),
      );
      body.append(match);
    }
    const full = lane !== "summary";
    const group = (name: string, items: (DashboardItem | MacRecord)[], next: Lane, number = 3) => {
      if (!items.length) return;
      const head = el("div", "hub-section");
      head.append(el("h3", "", name), el("span", "", String(items.length)));
      const shown = full ? limit : number;
      if (!full && items.length > shown)
        head.append(button("hub-all", () => navigate(next), t("查看全部", "See all")));
      body.append(head);
      for (const item of items.slice(0, shown)) body.append("key" in item ? savedItem(item) : rowOf(item));
      if (full && items.length > shown)
        body.append(
          button(
            "hub-text",
            () => {
              limit += 30;
              render();
            },
            t("查看更多", "Show more"),
          ),
        );
    };
    if (lane === "summary") {
      // Keep every unanswered item discoverable, independent of how
      // recently the session was active. Avoid repeating it in the next group.
      const needs = g.attention.filter(waiting);
      const unread = g.attention.filter((x) => !waiting(x));
      group(t("等你处理", "Needs you"), needs, "sessions", 4);
      group(t("待查看", "Unread results"), unread, "results");
      group(t("进行中", "Running"), g.live.filter(working), "sessions");
      const recent: (MacRecord | DashboardItem)[] = [
        ...g.live.filter((i) => i.state === "ready" && !needs.some((n) => n.room === i.id)),
        ...g.saved,
      ];
      group(t("继续工作", "Continue"), recent, "sessions");
      group(
        t("最近成果", "Recent results"),
        g.results.filter((i) => !i.unread && !i.asks),
        "results",
        2,
      );
    } else if (lane === "sessions") {
      group(t("已接入", "Connected"), g.live, "sessions");
      group(
        t("电脑在线", "On the host"),
        g.saved.filter((i) => i.state !== "saved"),
        "sessions",
      );
      group(
        t("历史会话", "Saved sessions"),
        g.saved.filter((i) => i.state === "saved"),
        "sessions",
      );
    } else {
      group(
        t("待查看", "Unread"),
        g.results.filter((i) => i.unread),
        "results",
      );
      group(
        t("最近 7 天", "Last 7 days"),
        g.results.filter((i) => !i.unread),
        "results",
      );
    }
    if (!body.querySelector(".hub-section")) {
      body.append(
        note(
          lane === "results"
            ? t("最近 7 天还没有成果。", "No results in the last seven days.")
            : t(
                "还没有会话。可以先收集材料，也可以新建会话。",
                "No sessions yet. Add materials or start a session.",
              ),
        ),
      );
    }
    body.scrollTop = y;
  }
  function render() {
    if (!o.visible()) return;
    const stateOk = allowed() && scope === state();
    const y = body.scrollTop,
      selectedKey =
        document.activeElement instanceof HTMLElement ? document.activeElement.dataset.hubJob : undefined;
    const ready = stateOk && !!data;
    part.classList.toggle("hub-empty", !ready);
    browser.hidden = !ready;
    titleBar.hidden = strip.hidden = tabs.hidden = !ready;
    if (!ready) {
      forgetHints();
      viewKey = "";
      detail.hidden = false;
      projects.replaceChildren();
      titleBar.replaceChildren();
      strip.replaceChildren();
      tabs.replaceChildren();
      detailStamp = "";
      body.replaceChildren();
      notice("");
      if (o.offline())
        body.append(
          note(
            t("主机连接已中断，恢复后重新读取。", "Connection lost. Projects reload when the host returns."),
          ),
        );
      else if (!control())
        body.append(
          note(t("接手控制后才能查看项目。", "Take control to see projects.")),
          button("hub-text", o.claim, t("接手控制", "Take control"), "phoneIcon"),
        );
      else if (!native())
        body.append(
          note(
            t(
              "此主机未启用原生项目。可以从电脑分享单条会话。",
              "Native projects are off. You can share one session from the host.",
            ),
          ),
          button("hub-text", o.share, t("接入分享", "Connect a share"), "pc"),
        );
      else if (!supported())
        body.append(
          note(t("请更新主机端后刷新。", "Update the host and reload.")),
          button("hub-text", o.fallback, t("打开项目目录", "Open projects"), "folder"),
        );
      else if (failed)
        body.append(
          note(
            t(
              "项目暂时不可读。请刷新或检查电脑上的项目登记。",
              "Cannot read projects. Refresh or check registration on the host.",
            ),
          ),
          button("hub-text", o.refresh, t("重试", "Retry"), "refreshIcon"),
        );
      else body.append(note(t("正在读取项目…", "Loading projects…")));
      return;
    }
    sort();
    projectHeading.textContent = t("项目", "Projects");
    addText.textContent = t("添加", "Add");
    add.setAttribute("aria-label", t("添加项目", "Add project"));
    search.placeholder = t("项目或会话", "Project or session");
    search.setAttribute("aria-label", t("查找项目或会话", "Find a project or session"));
    const g = groups.find((x) => x.source.id === selected);
    part.classList.toggle("hub-chosen", !!g && !browsing);
    const shown =
      g ??
      pins
        .map((id) => groups.find((x) => x.source.id === id && x.source.available && projectSearch(x, filter)))
        .find(Boolean) ??
      groups.find((x) => x.source.available && projectSearch(x, filter));
    if (shown) collectHints(shown);
    else forgetHints();
    const next = JSON.stringify([groups, pins, selected, filter, lane, limit, isEnglish(), headings]);
    if (viewKey === next) return;
    viewKey = next;
    drawList(shown?.source.id);
    if (restoredTop !== undefined) {
      projects.scrollTop = restoredTop;
      restoredTop = undefined;
    }
    o.didLayout();
    detail.hidden = !shown;
    if (shown) {
      if (prior !== shown.source.id) {
        lane = "summary";
        limit = 30;
        body.scrollTop = detail.scrollTop = 0;
      }
      drawDetail(shown);
      if (prior === shown.source.id) body.scrollTop = y;
      prior = shown.source.id;
    } else {
      titleBar.replaceChildren();
      body.replaceChildren();
      tabs.replaceChildren();
      strip.replaceChildren();
      prior = detailStamp = "";
    }
    if (selectedKey)
      Array.from(body.querySelectorAll<HTMLButtonElement>("[data-hub-job]"))
        .find((b) => b.dataset.hubJob === selectedKey)
        ?.focus({ preventScroll: true });
  }
  function show(container: HTMLElement) {
    if (part.parentNode !== container) container.replaceChildren(part);
    render();
  }
  function pinned(container: HTMLElement) {
    if (!allowed()) return;
    if (data && scope === state()) sort();
    const visible =
      scope === state()
        ? pins
            .map((id) => groups.find((g) => g.source.available && g.source.id === id))
            .filter((g): g is ProjectGroup => !!g)
        : [];
    const shortcuts = el("div", "hub-pinned");
    const header = button(
      "hub-home-heading hub-entry",
      () => o.open(),
      visible.length ? t("项目", "Projects") : t("项目工作台", "Project hub"),
      "folder",
    );
    header.setAttribute("aria-label", t("项目工作台", "Project hub"));
    if (!visible.length) header.append(el("kbd", "", "/hub"));
    header.append(glyph("right"));
    shortcuts.append(header);
    for (const g of visible) {
      const b = button("hub-shortcut", () => o.open({ id: g.source.id }), g.source.name);
      if (g.attention.length) b.append(el("b", "", String(g.attention.length)));
      b.title = g.source.name + " · " + subtitle(g);
      shortcuts.append(b);
    }
    container.append(shortcuts);
  }
  return {
    enter,
    place: (): HubPlace | undefined => {
      const source = groups.find((g) => g.source.id === prior)?.source;
      if (!source?.available || !allowed() || scope !== state() || !o.visible()) return;
      return {
        id: source.id,
        name: source.name,
        query: search.value,
        lane,
        limit,
        listTop: projects.scrollTop,
      };
    },
    show,
    back,
    searchKey,
    pinned,
    load,
    reconcile,
    available: allowed,
    clear: () => {
      clear();
      scope = "";
      pins = [];
    },
    leave: () => {
      generation++;
      forgetHints();
      desired = undefined;
      notice("");
      part.remove();
      body.replaceChildren();
      viewKey = detailStamp = "";
    },
    title: () =>
      o.demo
        ? t("离线演示", "Offline demo")
        : allowed() && data && scope === state()
          ? count(data.length, "个项目", "project")
          : hostName(),
  };
}
