import {
  idleChoices,
  type IdleMinutes,
  type ProcessRow,
  type ResourcePage,
  type ResourceRequest,
  type ReleaseResult,
} from "../src/resource-types.ts";
import type { Catalog, Room } from "./ui.ts";
import { $, el, glyph } from "./render.ts";
import { hostName, isEnglish, uiLocale } from "./locale.ts";

const t = (zh: string, en: string) => (isEnglish() ? en : zh);
const duration = (ms: number) => {
  const seconds = Math.floor(Math.max(0, ms) / 1000),
    minutes = Math.floor(seconds / 60);
  return minutes >= 60
    ? Math.floor(minutes / 60) + "h " + (minutes % 60) + "m"
    : minutes
      ? minutes + "m"
      : seconds + "s";
};
function reason(r: ProcessRow) {
  return {
    active: t("正在查看", "In view"),
    waiting: t("待回答或审批", "Needs input"),
    busy: t("任务进行中", "Busy"),
    queued: t("队列有消息", "Queued"),
    protected: t("草稿或传输中", "Draft or transfer"),
    attached: t("有其他连接", "Attached"),
    unverified: t("归属待核实", "Unverified"),
    idle: r.kind === "managed" && r.idleMs ? t("空闲 ", "Idle ") + duration(r.idleMs) : t("空闲", "Idle"),
  }[r.reason];
}
const kindLabel = (kind: ProcessRow["kind"]) =>
  ({
    managed: t("Pocket 后台", "Managed by Pocket"),
    shared: t("电脑分享", "Shared terminals"),
    workspace: t("隔离工作区", "Isolated workspaces"),
    lab: t("测试会话", "Lab sessions"),
  })[kind];
function button(label: string, run: () => void, cls = "") {
  const b = el("button", cls, label);
  b.type = "button";
  b.onclick = run;
  return b;
}
function note(text: string) {
  return el("p", "resource-note", text);
}
function mb(n: number) {
  return n >= 1024
    ? (n / 1024).toLocaleString(uiLocale(), { maximumFractionDigits: 1 }) + " GiB"
    : n + " MiB";
}
function ram(rows: ProcessRow[]) {
  const measured = rows.filter((r) => r.memoryMB !== undefined);
  return measured.length
    ? mb(measured.reduce((n, r) => n + r.memoryMB!, 0)) +
        (measured.length !== rows.length ? t("（部分）", " (partial)") : "")
    : "—";
}
export function resourceView(o: {
  catalog: () => Catalog;
  rooms: () => Room[];
  nameOf: (room: Room) => string;
  keep: () => string[];
  send: (q: ResourceRequest) => Promise<any>;
  visible: () => boolean;
  current: () => Room | undefined;
  back: () => void;
  demo: boolean;
}) {
  const sheet = $("resourceBody"),
    message = $("resourceStatus"),
    content = $("centerContent");
  let round = 0,
    busy = false;
  function clear() {
    round++;
    busy = false;
    sheet.replaceChildren();
    message.textContent = "";
    sheet.removeAttribute("aria-busy");
  }
  const label = (r: ProcessRow) => {
    const room = o.rooms().find((x) => x.id === r.room);
    return (
      (room && o.nameOf(room)) ||
      o.catalog().desktop?.find((x) => x.key === r.key)?.alias ||
      (r.key ? "#" + r.key : kindLabel(r.kind))
    );
  };
  function display(page: ResourcePage, current: () => boolean) {
    const seen = performance.now();
    // The phone also protects the open room before its next presence
    // update. This hold alone does not mean a draft or transfer exists.
    const focused = o.current()?.id;
    const rows = page.rows.map((r) =>
      r.reason === "protected" && focused && r.room === focused ? { ...r, reason: "active" as const } : r,
    );
    const managed = rows.filter((x) => x.kind === "managed");
    const eligible = rows.filter((r) => r.eligible);
    const actions = el("div", "resource-actions");
    const info = el("div", "process-summary");
    const at = new Date(page.at).toLocaleTimeString(uiLocale(), {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    info.append(
      el("strong", "", t("已接入 ", "Connected ") + rows.length),
      el("time", "", at),
      el("span", "", "RSS  " + ram(rows)),
    );
    sheet.replaceChildren(info);
    function renderControls() {
      actions.replaceChildren();
      if (!page.minutes) return;
      const pick = el("div", "idle-options");
      const caption = t("Pocket 后台自动释放", "Auto-release idle Pocket windows");
      pick.setAttribute("role", "group");
      pick.setAttribute("aria-label", caption);
      for (const n of idleChoices) {
        const c = button(n + t(" 分钟", " min"), () => confirm(n));
        c.setAttribute("aria-pressed", String(n === page.minutes));
        pick.append(c);
      }
      actions.append(el("h3", "", caption), pick);
      const release = button(
        eligible.length
          ? t("释放空闲窗口 · ", "Release idle windows · ") + eligible.length
          : t("暂无可释放窗口", "No idle windows to release"),
        () => confirm(),
        "resource-release",
      );
      release.id = "releaseIdle";
      release.disabled = !eligible.length;
      actions.append(release);
      if (eligible.length === 4 && managed.filter((x) => x.reason === "idle").length > 4)
        actions.append(note(t("每次最多释放 4 个窗口。", "Release up to four windows at a time.")));
    }
    async function apply(n?: IdleMinutes) {
      if (!current() || busy) return;
      if (performance.now() - seen > 55000) {
        void load(t("快照已更新。请重新确认。", "Snapshot refreshed. Confirm again."));
        return;
      }
      busy = true;
      const epoch = o.catalog().client?.epoch;
      if (epoch === undefined) {
        clear();
        return;
      }
      actions.querySelectorAll("button").forEach((b) => (b.disabled = true));
      message.textContent = n ? t("正在保存…", "Saving…") : t("正在逐一核对窗口…", "Rechecking each window…");
      const check = page.check;
      try {
        let text = "";
        if (n) {
          await o.send({ op: "idlePolicy", epoch, check, minutes: n });
          text = t("已保存。空闲计时重新开始。", "Saved. Idle timers restarted.");
        } else {
          const result: ReleaseResult = await o.send({ op: "releaseIdle", epoch, check, keep: o.keep() });
          text =
            t("已释放 ", "Released ") +
            result.closed +
            t(" · 跳过 ", " · Skipped ") +
            result.kept +
            (result.unknown ? t(" · 未确认 ", " · Unconfirmed ") + result.unknown : "");
        }
        if (current()) {
          busy = false;
          void load(text);
        }
      } catch {
        if (!current()) return;
        busy = false;
        sheet.replaceChildren();
        message.textContent = t(
          "操作未确认，请刷新核对。不会自动重试。",
          "Action unconfirmed. Refresh to check. There is no automatic retry.",
        );
        sheet.append(button(t("重新检查", "Check again"), () => void load(), "resource-release"));
      }
    }
    function confirm(n?: IdleMinutes) {
      if (!current() || busy || (n && n === page.minutes)) return;
      const title = el(
        "strong",
        "",
        n
          ? t("改为空闲 " + n + " 分钟后释放？", "Release after " + n + " idle minutes?")
          : t(
              "释放这 " + eligible.length + " 个窗口？",
              "Release " + eligible.length + " idle " + (eligible.length === 1 ? "window?" : "windows?"),
            ),
      );
      actions.replaceChildren(title);
      if (!n) {
        const list = el("ul", "release-list");
        for (const item of eligible) list.append(el("li", "", label(item) + "  ·  " + mbOrDash(item)));
        actions.append(list);
      }
      actions.append(
        note(
          n
            ? t("仅影响这台主机的 Pocket 后台窗口。", "Applies only to Pocket windows on this host.")
            : t(
                "保留会话历史。出现新活动的窗口会跳过。",
                "History stays available. Windows with new activity will be skipped.",
              ),
        ),
      );
      const buttons = el("div", "release-buttons"),
        cancel = button(t("取消", "Cancel"), () => {
          renderControls();
          actions.querySelector<HTMLButtonElement>(n ? '[aria-pressed="true"]' : "#releaseIdle")?.focus();
        }),
        proceed = button(
          n ? t("确认保存", "Save setting") : t("确认释放", "Release now"),
          () => void apply(n),
          "resource-confirm",
        );
      buttons.append(cancel, proceed);
      actions.append(buttons);
      cancel.focus({ preventScroll: true });
      actions.scrollIntoView({ block: "nearest" });
    }
    function mbOrDash(r: ProcessRow) {
      return r.memoryMB === undefined ? "—" : mb(r.memoryMB);
    }
    if (page.minutes) {
      sheet.append(actions);
      renderControls();
    } else if (page.minutes === null)
      sheet.append(
        note(
          t(
            "回收设置暂不可读，已暂停自动释放。请检查主机存储。",
            "Auto-release paused. Check host storage for an unreadable policy.",
          ),
        ),
      );
    if (!rows.length) sheet.append(note(t("暂无已接入的 OMP 进程。", "No connected OMP processes.")));
    for (const kind of ["managed", "shared", "workspace", "lab"] as const) {
      const group = rows.filter((r) => r.kind === kind);
      if (!group.length) continue;
      const heading = el("h3", "", kindLabel(kind) + " · " + group.length);
      if (kind !== "managed") heading.append(el("span", "", t("不自动释放", "Kept open")));
      sheet.append(heading);
      for (const r of group) {
        const line = el("div", "process-line"),
          facts = el("span", "");
        line.dataset.state = r.reason;
        const runtime =
          r.runtimeMs !== undefined
            ? t("运行 ", "Up ") + duration(r.runtimeMs)
            : r.linkedMs !== undefined
              ? t("接入 ", "Linked ") + duration(r.linkedMs)
              : "";
        facts.append(
          el("strong", "", label(r)),
          el("small", "", [reason(r), runtime].filter(Boolean).join(" · ")),
        );
        line.append(facts, el("b", "", mbOrDash(r)));
        sheet.append(line);
      }
    }
    sheet.append(
      note(
        t(
          "仅统计 Pocket 已接入或核实的进程。RSS 是驻留内存估计，共享内存可能重复计入。",
          "Only connected or verified processes are shown. RSS estimates resident memory and may count shared pages twice.",
        ),
      ),
    );
  }
  async function load(status = "") {
    if (!o.visible() || busy) return;
    clear();
    content.scrollTop = 0;
    if (o.demo) {
      message.textContent = t(
        "演示没有连接主机。连接后可查看进程与内存。",
        "Connect a host to see processes and memory.",
      );
      return;
    }
    if ((o.catalog().version ?? 0) < 25) {
      message.textContent = t(
        "请先更新主机端，再刷新网页。",
        "Update Pocket on the host and reload this page.",
      );
      return;
    }
    const epoch = o.catalog().client?.epoch;
    if (epoch === undefined) return;
    const id = round;
    const current = () => id === round && o.visible() && o.catalog().client?.epoch === epoch;
    message.textContent =
      status || t("正在核对 " + hostName() + " 上的进程…", "Checking processes on " + hostName() + "…");
    sheet.setAttribute("aria-busy", "true");
    try {
      const page: ResourcePage = await o.send({ op: "resources", epoch, keep: o.keep() });
      if (!current()) return;
      message.textContent = status;
      display(page, current);
    } catch {
      if (current())
        message.textContent = [
          status,
          t("暂时无法读取进程。请稍后刷新。", "Cannot read processes. Refresh in a moment."),
        ]
          .filter(Boolean)
          .join(" ");
    } finally {
      if (current()) sheet.removeAttribute("aria-busy");
    }
  }
  const back = $("backHealth");
  back.onclick = o.back;
  back.prepend(glyph("returnIcon"));
  return { load, clear };
}
