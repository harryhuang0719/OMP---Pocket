import { milestoneLabel } from "./task-history.ts";
import { agentRows } from "./team.ts";
import type { CallReceipt, RunView } from "../src/run-log.ts";
import type { Room, Catalog } from "./ui.ts";
import type { Delivery } from "../src/transfer.ts";
import type { Auxiliary } from "./center.ts";
import { $, el, glyph, hhmm, toast } from "./render.ts";
import { msg, quantity, localizedLabels, isEnglish } from "./locale.ts";
import { stepCount, waitWord } from "./brief.ts";

const labels = localizedLabels({
  running: "运行中",
  failed: "失败",
  done: "完成",
  background: "转入后台",
  ended: "结束",
  interrupted: "已中断",
  started: "已开始",
  waiting: "等你处理",
  resumed: "已继续",
  stopped: "已停止",
  finished: "已完成",
  progress: "进行中",
});
export function elapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
}

export function timeline(o: {
  current: () => Room | undefined;
  allowed: () => boolean;
  catalog: () => Catalog;
  send: (q: Auxiliary, signal?: AbortSignal) => Promise<any>;
  preview: (file: Delivery) => void;
  center: () => void;
  demo: boolean;
  dismiss: () => void;
}) {
  const panel = $<HTMLDialogElement>("traceSheet"),
    list = $("traceCalls"),
    files = $("traceFiles"),
    summary = $("traceSummary"),
    status = $("traceState"),
    bar = $<HTMLButtonElement>("progress"),
    time = $("progressTime");
  let session = "",
    signature = "",
    request: AbortController | undefined,
    clock = 0;
  let log: RunView | undefined;
  const unavailable = new Set<string>();
  let cycle = 0;
  const notice = el("p", "trace-note");
  notice.id = "traceNotice";
  notice.setAttribute("role", "status");
  const access = () => {
    const s = o.current(),
      peer = o.catalog().client;
    return s && o.allowed() && !s.lab && (o.demo || (o.catalog().version ?? 0) >= 17)
      ? JSON.stringify([s.id, peer?.id, peer?.epoch])
      : "";
  };
  const now = () => Date.now() + skew;
  let skew = 0,
    sample: number | undefined;
  function clear() {
    request?.abort();
    request = undefined;
    log = undefined;
    cycle++;
    unavailable.clear();
    notice.textContent = "";
    session = signature = "";
    files.replaceChildren();
    list.replaceChildren();
    status.textContent = summary.textContent = "";
  }
  function close() {
    panel.close();
    clear();
  }
  function reset() {
    close();
    window.clearInterval(clock);
    clock = 0;
    bar.hidden = true;
    time.textContent = "";
  }
  function tick() {
    const r = o.current();
    if (!r) return;
    if (r.progress && r.working) time.textContent = elapsed(now() - r.progress.start);
    if (panel.open && log?.start && r.working) $("traceElapsed").textContent = elapsed(now() - log.start);
    if (panel.open)
      for (const t of list.querySelectorAll<HTMLElement>("[data-since]"))
        t.textContent = elapsed(now() - Number(t.dataset.since));
  }
  function step(at: number, text: string, kind: string, note = "", running = false) {
    const li = el("li", "trace-line " + kind),
      stamp = el("time", "", hhmm(at));
    stamp.dateTime = new Date(at).toISOString();
    const state = el("span", "trace-label", text);
    li.append(stamp, el("i", ""), state);
    if (note || running) {
      const detail = el("span", "trace-timing", note);
      if (running) detail.dataset.since = String(at);
      li.append(detail);
    }
    return li;
  }
  function call(c: CallReceipt) {
    const ms = c.end === undefined ? undefined : Math.max(0, c.end - c.at);
    const duration = ms === undefined ? "" : ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s";
    const li = step(c.at, c.name, c.state, duration, c.state === "running");
    const label = li.querySelector(".trace-label")!;
    label.append(el("small", "", labels[c.state]));
    if (c.note) label.append(el("span", "trace-why", c.note));
    return li;
  }
  async function file(key: string, name: string) {
    const start = session,
      room = o.current(),
      turn = log?.start,
      version = cycle;
    const valid = () =>
      version === cycle && session === start && panel.open && access() === start && turn === log?.start;
    if (!room || !start || !valid() || unavailable.has(key)) return;
    try {
      const { files: items } = await o.send({ op: "files", room: room.id });
      if (!valid()) return;
      const f: Delivery | undefined = items.find((v: Delivery) => v.key === key && v.name === name);
      if (!f || !log?.files.some((v) => v.key === key && v.name === name)) {
        unavailable.add(key);
        paint();
        return;
      }
      close();
      o.preview(f);
    } catch {
      if (valid()) status.textContent = msg("进度暂不可用，请刷新。");
    }
  }
  function paint() {
    const r = o.current();
    if (!r || !log || !panel.open || session !== access()) return;
    const scroll = $("traceScroll");
    const y = scroll.scrollTop,
      followLatest = !list.children.length || y + scroll.clientHeight >= scroll.scrollHeight - 10;
    const events = (o.catalog().activity ?? []).filter((e) => e.room === r.id && e.start === log!.start);
    const final = events.find((e) => ["failed", "finished", "stopped"].includes(e.kind));
    const start = log.start || r.progress?.start || 0;
    const end = final?.at ?? log.end;
    const stage = r.stopping
      ? msg("正在停止…")
      : waitWord(r) ||
        (r.working
          ? msg("运行中")
          : log.result
            ? labels[log.result]
            : final
              ? labels[final.kind]
              : end
                ? msg("已结束")
                : msg("暂无进行中的任务"));
    status.textContent = stage;
    const count = el("strong", "", quantity(log.steps, " 次工具"));
    const duration = el(
      "span",
      "",
      start && (r.working || end) ? elapsed((r.working ? now() : end!) - start) : "—",
    );
    duration.id = "traceElapsed";
    summary.replaceChildren(count, duration);
    const data: { at: number; line: HTMLElement }[] = [];
    const recorded = new Set<string>();
    for (const e of log.history?.events ?? []) {
      if (!["submitted", "queued", "received", "echo", "waiting", "resumed"].includes(e.kind)) continue;
      recorded.add(e.kind + "." + e.at);
      data.push({ at: e.at, line: step(e.at, milestoneLabel(e.kind), e.kind) });
    }
    if (start) data.push({ at: start, line: step(start, msg("已开始"), "started") });
    if (log.skipped) data.push({ at: start, line: step(start, msg("仅显示最近 80 次工具调用"), "partial") });
    for (const e of events.slice().reverse()) {
      if ((e.kind === "waiting" || e.kind === "resumed") && !recorded.has(e.kind + "." + e.at))
        data.push({ at: e.at, line: step(e.at, labels[e.kind], e.kind) });
    }
    for (const c of log.calls) data.push({ at: c.at, line: call(c) });
    if (end && !r.working)
      data.push({ at: end, line: step(end, stage, final?.kind ?? log.result ?? "ended") });
    list.replaceChildren(...data.sort((a, b) => a.at - b.at).map((x) => x.line));
    if (!data.length) list.append(el("li", "trace-empty", msg("任务开始后，这里会显示执行记录。")));
    files.replaceChildren();
    if (log.agents?.children.length)
      files.append(el("h3", "", isEnglish() ? "OMP agents" : "OMP 子任务"), agentRows(log.agents));
    const currentFiles = log.files.filter((item) => !unavailable.has(item.key));
    if (currentFiles.length || unavailable.size || log.missing) files.append(el("h3", "", msg("本轮文件")));
    for (const item of currentFiles) {
      const button = el("button", "trace-file");
      button.type = "button";
      button.append(glyph("documents"), el("span", "", item.name), glyph("right"));
      button.onclick = () => void file(item.key, item.name);
      files.append(button);
    }
    // A replaced file should never turn into another action under the finger.
    if (unavailable.size || log.missing) {
      notice.textContent = msg("文件已变化，请从成果列表重新打开。");
      files.append(notice);
    }
    scroll.scrollTop = followLatest ? scroll.scrollHeight : y;
    tick();
  }
  function sync() {
    const r = o.current(),
      c = o.catalog();
    if (sample !== c.serverTime) {
      sample = c.serverTime;
      skew = sample ? sample - Date.now() : 0;
    }
    const scope = access();
    $("traceInfo").hidden = !scope;
    if (panel.open && scope !== session) close();
    if (!r?.working || r.waiting || bar.hidden) {
      window.clearInterval(clock);
      clock = 0;
    } else if (!clock) clock = window.setInterval(tick, 1000);
    const count = r?.now?.step
      ? stepCount(r.now.step)
      : r?.agents?.active
        ? r.agents.active + "/" + r.agents.total + (isEnglish() ? " agents" : " 子任务")
        : r?.progress
          ? quantity(r.progress.steps, " 次工具")
          : "";
    $("progressCount").textContent = count && count + " · ";
    time.textContent = r?.progress ? elapsed(now() - r.progress.start) : "";
    tick();
    if (!r || !panel.open || !session || scope !== session) return;
    const change = JSON.stringify([
      r.id,
      r.working,
      r.stopping,
      r.stream.length > 0,
      r.waiting,
      r.progress?.start,
      r.progress?.steps,
      r.agentTick,
      r.tool,
      r.info?.executing,
      r.rows.at(-1)?.id,
      c.library?.outputs?.[r.id]?.stamp,
      c.activity?.find((x) => x.room === r.id)?.seq,
      c.library?.completed.find((t) => t.room === r.id)?.id,
    ]);
    if (change === signature) return;
    signature = change;
    request?.abort();
    const ctl = (request = new AbortController());
    const valid = () =>
      !ctl.signal.aborted && panel.open && access() === scope && session === scope && signature === change;
    if (!log) status.textContent = msg("读取中…");
    void o
      .send({ op: "runLog", room: r.id, epoch: c.client!.epoch }, ctl.signal)
      .then((v: RunView) => {
        if (!valid()) return;
        if (log?.start !== v.start) unavailable.clear();
        else
          for (const item of log.files)
            if (!v.files.some((f) => f.key === item.key)) unavailable.add(item.key);
        log = v;
        paint();
      })
      .catch(() => {
        if (valid()) {
          status.textContent = msg("进度暂不可用，请刷新。");
          signature = "";
        }
      });
  }
  function open() {
    if (!access()) return o.center();
    o.dismiss();
    session = access();
    signature = "";
    panel.showModal();
    sync();
  }
  bar.onclick = open;
  $("traceInfo").onclick = () => {
    $<HTMLDialogElement>("info").close();
    open();
  };
  $("traceClose").onclick = close;
  $("traceTasks").onclick = () => {
    close();
    o.center();
  };
  $("traceRefresh").onclick = () => {
    signature = "";
    sync();
  };
  panel.onclose = () => {
    if (!panel.open) clear();
  };
  return { sync, open, reset, paint };
}
