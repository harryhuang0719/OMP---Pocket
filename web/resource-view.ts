import {
  idleChoices,
  type IdleMinutes,
  type MemorySample,
  type ProcessRow,
  type ResourcePage,
  type ResourceRequest,
  type ReleaseResult,
} from "../src/resource-types.ts";
import type { Catalog, Room } from "./ui.ts";
import { stateWord } from "./brief.ts";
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
    waiting: stateWord("waiting"),
    busy: r.leftover
      ? t("后台任务还在运行 · ", "Background work still running · ") + r.leftover
      : t("任务进行中", "Task running"),
    queued: t("有消息排队", "Messages queued"),
    protected: t("草稿或传输中", "Draft or transfer"),
    attached: t("有其他连接或无独占控制权", "Another connection or no exclusive control"),
    unverified: t("未核实窗口归属", "Window ownership unverified"),
    unseen: t("结果还没看过", "Result not seen yet"),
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
function memory(footprint?: number, rss?: number) {
  if (footprint !== undefined) return t("占用 ", "Footprint ") + mb(footprint);
  if (rss !== undefined) return "RSS " + mb(rss);
  return t("未测得", "Not measured");
}
function mainMemory(sample: MemorySample) {
  return memory(sample.footprintMB, sample.memoryMB);
}
function ram(rows: ProcessRow[]) {
  // Count session roots only. Never substitute an RSS reading into a footprint sum.
  const field = rows.some((r) => r.footprintMB !== undefined) ? "footprintMB" : "memoryMB";
  let total = 0,
    count = 0;
  for (const r of rows) {
    const value = r[field];
    if (value === undefined) continue;
    total += value;
    count++;
  }
  if (!count) return memory();
  return (
    (field === "footprintMB" ? memory(total) : memory(undefined, total)) +
    (count < rows.length ? t("（部分）", " (partial)") : "")
  );
}
function reading(cls: string, title: string, value: string) {
  const row = el("div", "resource-reading " + cls);
  row.append(el("strong", "", title), el("b", "", value));
  return row;
}
function children(line: HTMLElement, sample: MemorySample) {
  const n = sample.children;
  if (n === 0 && !sample.partial) {
    line.append(el("small", "process-children", t("无子进程", "No child processes")));
  } else if (n || sample.childMemoryMB !== undefined || sample.childFootprintMB !== undefined) {
    const label =
      n === undefined
        ? t("子进程", "Child processes")
        : t(n + " 个子进程", n + (n === 1 ? " child process" : " child processes"));
    line.append(reading("process-children", label, memory(sample.childFootprintMB, sample.childMemoryMB)));
  }
  if (sample.partial) line.append(el("small", "sample-partial", t("部分数据缺失", "Partial sample")));
}
type Snapshot = Omit<ResourcePage, "check" | "at">;
type Live = Pick<ResourcePage, "check" | "at"> & { current: () => boolean; age: () => number };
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
    busy = false,
    stopClock: (() => void) | undefined;
  function clear() {
    round++;
    busy = false;
    stopClock?.();
    sheet.replaceChildren();
    message.textContent = "";
    sheet.removeAttribute("aria-busy");
  }
  const label = (r: ProcessRow) => {
    if (o.demo) return r.room || kindLabel(r.kind);
    const room = o.rooms().find((x) => x.id === r.room);
    return (
      (room && o.nameOf(room)) ||
      o.catalog().desktop?.find((x) => x.key === r.key)?.alias ||
      (r.key ? "#" + r.key : kindLabel(r.kind))
    );
  };
  function display(page: Snapshot, live?: Live) {
    const received = live?.age() ?? 0;
    // The phone also protects the open room before its next presence
    // update. This hold alone does not mean a draft or transfer exists.
    const focused = live && o.current()?.id;
    const rows = page.rows.map((r) =>
      r.reason === "protected" && focused && r.room === focused ? { ...r, reason: "active" as const } : r,
    );
    const managed = rows.filter((x) => x.kind === "managed");
    const eligible = rows.filter((r) => r.eligible);
    const actions = el("div", "resource-actions");
    const info = el("div", "process-summary");
    info.append(el("strong", "", t("OMP 主进程 × ", "OMP main × ") + rows.length));
    if (live) {
      const at = new Date(live.at).toLocaleTimeString(uiLocale(), {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      });
      info.append(el("time", "", at));
    }
    if (rows.length) info.append(el("span", "", ram(rows)));
    sheet.replaceChildren(info);
    if (page.host) {
      const host = el("div", "resource-host");
      host.append(
        reading("process-main", t("Pocket 主机服务", "Pocket host service"), mainMemory(page.host)),
      );
      children(host, page.host);
      sheet.append(host);
    }
    const speech = page.speech;
    if (speech) {
      const line = el("div", "resource-speech");
      line.dataset.state = speech.state;
      const state = {
        unavailable: t("不可用", "Unavailable"),
        idle: t("未运行", "Not running"),
        receiving: t("接收中", "Receiving"),
        running: t("识别中", "Transcribing"),
        stopping: t("退出中", "Stopping"),
      }[speech.state];
      line.append(reading("speech-state", t("临时语音识别", "Temporary speech worker"), state));
      if (speech.current || speech.state === "running" || speech.state === "stopping") {
        line.append(
          reading(
            "speech-current",
            t("当前", "Current"),
            speech.current ? mainMemory(speech.current) : memory(),
          ),
        );
        if (speech.current) children(line, speech.current);
      }
      if (speech.peakMB !== undefined && speech.peakKind) {
        const active = speech.state === "running" || speech.state === "stopping";
        line.append(
          reading(
            "speech-peak",
            active ? t("本次采样峰值", "Sampled peak this run") : t("上次采样峰值", "Last sampled peak"),
            speech.peakKind === "footprint" ? memory(speech.peakMB) : memory(undefined, speech.peakMB),
          ),
        );
      }
      sheet.append(line);
    }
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
      if (
        eligible.length === 4 &&
        managed.filter((x) => x.reason === "idle" || x.reason === "unseen").length > 4
      )
        actions.append(note(t("每次最多释放 4 个窗口。", "Release up to four windows at a time.")));
    }
    // The host consumes a one-minute plan. Expire sooner if an idle window comes due.
    let expires = 55000;
    function ready() {
      if (!live?.current() || busy || document.hidden) return false;
      if (live.age() >= expires) {
        void load(t("快照已过期，请核对后重新确认。", "Snapshot expired. Review and confirm again."));
        return false;
      }
      return true;
    }
    async function apply(n?: IdleMinutes) {
      if (!live || !ready()) return;
      busy = true;
      stopClock?.();
      const epoch = o.catalog().client?.epoch;
      if (epoch === undefined) {
        clear();
        return;
      }
      actions.querySelectorAll("button").forEach((b) => (b.disabled = true));
      message.textContent = n ? t("正在保存…", "Saving…") : t("正在逐一核对窗口…", "Rechecking each window…");
      const check = live.check;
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
        if (live.current()) {
          busy = false;
          void load(text);
        }
      } catch {
        if (!live.current()) return;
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
      if ((n && n === page.minutes) || !ready()) return;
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
        // The row of a result that nobody has seen leaves the menu with its window. So it is said here.
        for (const item of eligible)
          list.append(
            el(
              "li",
              "",
              [label(item), mainMemory(item), ...(item.reason === "unseen" ? [reason(item)] : [])].join(
                "  ·  ",
              ),
            ),
          );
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
    if (live && page.minutes) {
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
    const clocks: { node: HTMLElement; remaining: number }[] = [];
    for (const kind of ["managed", "shared", "workspace", "lab"] as const) {
      const group = rows.filter((r) => r.kind === kind);
      if (!group.length) continue;
      const heading = el("h3", "", kindLabel(kind) + " · " + group.length);
      if (kind !== "managed") heading.append(el("span", "", t("不按空闲回收", "No idle release")));
      sheet.append(heading);
      for (const r of group) {
        const line = el("div", "process-line");
        line.dataset.state = r.reason;
        line.append(reading("process-main", label(r), t("主进程 · ", "Main · ") + mainMemory(r)));
        children(line, r);
        const runtime =
          r.runtimeMs !== undefined
            ? t("运行 ", "Up ") + duration(r.runtimeMs)
            : r.linkedMs !== undefined
              ? t("接入 ", "Linked ") + duration(r.linkedMs)
              : "";
        const facts = el("small", "process-facts", [reason(r), runtime].filter(Boolean).join(" · "));
        if (r.finishClose) {
          const finish = el(
            "small",
            "finish-close",
            r.finishClose === "settling"
              ? t("成功后关闭 · 正在核对退出条件", "Close on success · Checking before exit")
              : t("已选择成功后关闭", "Close on success enabled"),
          );
          finish.dataset.state = r.finishClose;
          line.append(finish);
        } else if (kind === "managed" && (r.reason === "idle" || r.reason === "unseen") && page.minutes) {
          if (r.reason === "idle" && r.eligible && r.idleMs !== undefined) {
            const remaining = page.minutes * 60000 - r.idleMs;
            if (remaining > 0) expires = Math.min(expires, received + remaining);
            const node = el("span", "idle-countdown");
            clocks.push({ node, remaining });
            facts.append(" · ", node);
          } else if (!r.eligible) {
            facts.append(
              eligible.length === 4
                ? t(" · 不在本批 4 个窗口内", " · Outside this batch of four")
                : t(" · 待主机核实", " · Awaiting host check"),
            );
          }
        }
        line.append(facts);
        sheet.append(line);
      }
    }
    sheet.append(
      note(
        t(
          "合计仅含已接入或核实的 OMP 主进程。占用指 macOS 物理内存占用。无法读取时显示 RSS（驻留内存），共享页可能重复计入。",
          "Only linked or verified OMP main processes count toward the total. If macOS physical footprint is unavailable, RSS shows resident memory and may count shared pages twice.",
        ),
      ),
    );
    if (!clocks.length) return;
    // Estimate locally. Only the host can verify uninterrupted idle time and release a window.
    let timer: number;
    function tick() {
      window.clearTimeout(timer);
      if (live && (!live.current() || document.hidden)) return;
      const age = live?.age() ?? 0;
      let pending = false;
      for (const { node, remaining } of clocks) {
        const seconds = Math.ceil((remaining - (age - received)) / 1000);
        if (age >= expires) {
          node.textContent = t("快照已过期，请刷新", "Snapshot expired. Refresh.");
        } else if (seconds <= 0) {
          node.textContent = t("等待主机复核，请刷新", "Due for a host check. Refresh.");
        } else {
          const mmss = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
          node.textContent = t("约 " + mmss + " 后自动释放", "Auto-release in ~" + mmss);
          pending = true;
        }
      }
      if (live && pending) timer = window.setTimeout(tick, Math.min(1000, expires - age));
      else stopClock?.();
    }
    if (live) {
      document.addEventListener("visibilitychange", tick);
      stopClock = () => {
        window.clearTimeout(timer);
        document.removeEventListener("visibilitychange", tick);
        stopClock = undefined;
      };
    }
    tick();
  }
  async function load(status = "") {
    if (!o.visible() || busy) return;
    clear();
    content.scrollTop = 0;
    if (o.demo) {
      message.textContent = t(
        "离线示例 · 以下为示例数据，未连接主机，不能释放窗口。",
        "Offline example · Sample data only. No host is connected and windows cannot be released.",
      );
      display({
        host: { footprintMB: 83 },
        speech: { state: "idle", peakMB: 1218, peakKind: "footprint" },
        minutes: 15,
        rows: [
          {
            kind: "managed",
            room: t("导出复核", "Export review"),
            reason: "idle",
            idleMs: 164000,
            eligible: true,
            footprintMB: 326,
            children: 2,
            childFootprintMB: 79,
          },
          {
            kind: "managed",
            room: t("夜间测试", "Nightly tests"),
            reason: "busy",
            finishClose: "running",
            footprintMB: 412,
          },
        ],
      });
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
    const id = round,
      start = performance.now(),
      wall = Date.now();
    // Include time in transit and device sleep without comparing phone and host clocks.
    const age = () => Math.max(performance.now() - start, Date.now() - wall);
    const current = () => id === round && o.visible() && o.catalog().client?.epoch === epoch;
    message.textContent =
      status || t("正在核对 " + hostName() + " 上的进程…", "Checking processes on " + hostName() + "…");
    sheet.setAttribute("aria-busy", "true");
    try {
      const page: ResourcePage = await o.send({ op: "resources", epoch, keep: o.keep() });
      if (!current()) return;
      message.textContent = status;
      display(page, { check: page.check, at: page.at, current, age });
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
