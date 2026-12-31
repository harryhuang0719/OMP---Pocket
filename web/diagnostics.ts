import { version as webVersion } from "../package.json";
import type { Diagnostics, Organize } from "../src/shared.ts";
import type { Auxiliary } from "./center.ts";
import type { Room, Catalog } from "./ui.ts";
import { $, el, glyph, copy } from "./render.ts";
import { hostName, isEnglish, msg, quantity, uiLabel, uiLocale } from "./locale.ts";
import { stageHint } from "./share-guide.ts";
import { diagnosticText, linkStats, type Cause } from "./connection-log.ts";
import { resourceView } from "./resource-view.ts";

const t = (zh: string, en: string) => (isEnglish() ? en : zh);
const formatTime = (at: number) =>
  new Date(at).toLocaleTimeString(uiLocale(), {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
function advice(reason: Cause, recovered = false) {
  if (recovered) {
    if (reason === "offline")
      return t("设备曾离线，连接已恢复。", "Device was offline. Connection restored.");
    if (reason === "network") return t("主机曾短暂失联，现已恢复。", "The host is reachable again.");
    if (reason === "timeout") return t("同步曾超时，现已恢复。", "Sync resumed after a timeout.");
    if (reason === "expired") return t("已重新建立连接。", "The connection has been renewed.");
    if (reason === "rate") return t("请求曾过于频繁，现已恢复。", "The request limit cleared.");
  }
  return {
    offline: t("网络离线。检查 Wi-Fi 或蜂窝网络。", "Offline. Check Wi-Fi or mobile data."),
    network: t(
      "联系不到主机。请检查主机是否唤醒、入口是否在线。",
      "Host unreachable. Check that the host is awake and its connection is up.",
    ),
    timeout: t("同步超时。切换网络后再检查。", "Sync timed out. Check your network and retry."),
    rate: t("请求过于频繁。稍后再试。", "Too many requests. Try again shortly."),
    sync: t("记录不同步，已请求完整记录。", "Sync mismatch. A fresh copy was requested."),
    expired: t("连接已过期。如未恢复，请重新连接。", "Connection expired. Reconnect if needed."),
    delivery: t(
      "有消息未确认。请在 /recover 核对后再操作。",
      "Delivery uncertain. Check /recover before resending.",
    ),
    probe: t("检查未完成。请稍后重试。", "Check incomplete. Try again shortly."),
  }[reason];
}
export function diagnostics(o: {
  rooms: () => Room[];
  current: () => Room | undefined;
  catalog: () => Catalog;
  send: (q: Auxiliary) => Promise<any>;
  online: () => boolean;
  visible: () => boolean;
  allowed: () => boolean;
  keep: () => string[];
  nameOf: (room: Room) => string;
  demo: boolean;
  manage: (change: Organize) => Promise<boolean>;
}) {
  const lines = $("statusLines"),
    summary = $("connectionStatus"),
    health = $("healthOverview"),
    resources = $("resourcesView"),
    probe = $<HTMLButtonElement>("probeSearch"),
    keep = $<HTMLButtonElement>("keepAwake"),
    report = $<HTMLButtonElement>("copyDiagnostics"),
    view = $<HTMLButtonElement>("viewResources"),
    nav = $("healthNav");
  const canRead = () => o.allowed() && !!o.catalog().client?.control && o.online();
  const detail = resourceView({
    ...o,
    visible: () => o.visible() && !resources.hidden && (o.demo || canRead()),
    back: () => {
      open(false);
      view.focus({ preventScroll: true });
    },
  });
  let generation = 0,
    last: Diagnostics | undefined,
    screen = "",
    loading = false;
  const cap = () =>
    [
      o.catalog().client?.id,
      o.catalog().client?.epoch,
      o.allowed(),
      o.online(),
      o.catalog().library?.search?.skill,
      isEnglish(),
    ].join("/");
  function clear() {
    ++generation;
    screen = "";
    last = undefined;
    loading = false;
    probe.hidden = true;
    probe.textContent = "";
    report.disabled = true;
    nav.hidden = true;
    summary.replaceChildren();
    lines.replaceChildren();
    detail.clear();
  }
  function showKeep() {
    const lib = o.catalog().library;
    keep.setAttribute("aria-checked", String(!!lib?.keepAwake));
    keep.textContent = lib?.keepAwake ? msg("开") : msg("关");
    keep.disabled = !canRead() || !lib || o.demo;
  }
  function metric(name: string, v: string, bad = false) {
    const row = el("div", "health-line");
    row.append(el("span", "", name), el("b", bad ? "warning" : "", v));
    lines.append(row);
  }
  function signal(connected: boolean, d?: Diagnostics) {
    const stats = linkStats.snapshot();
    const status = el("div", "link-summary");
    const issue = !connected || !d?.omp;
    status.append(
      glyph(issue ? "warningMark" : "wifi"),
      el(
        "strong",
        "",
        !connected
          ? t("未能连接", "Connection failed")
          : !d?.omp
            ? t("主机已连接，OMP 待检查", "Host online · check OMP")
            : hostName() + t(" 已连接", " connected"),
      ),
    );
    if (connected && stats.last) status.append(el("b", "", stats.last.ms + " ms"));
    summary.replaceChildren(status);
    const webHost = d?.version ?? o.catalog().hostVersion;
    const warn = (txt: string) => summary.append(el("p", "link-advice", txt));
    if (webHost && webHost !== webVersion)
      warn(
        t(
          "网页与主机版本不同。请保存草稿，刷新后再操作。",
          "Version mismatch. Save your draft and reload before continuing.",
        ),
      );
    if (connected && d && !d.omp)
      warn(
        t("在主机运行 ./omp-pocket doctor 检查 OMP。", "Run ./omp-pocket doctor on the host to check OMP."),
      );
    else if (connected && (stats.last?.ms ?? 0) > 1000)
      warn(t("网络较慢。发送后请先等回执。", "Slow connection. Wait for a receipt before sending again."));
    if (!connected && stats.failure) warn(advice(stats.failure.code));
  }
  function connectionRows(online = true) {
    const stats = linkStats.snapshot();
    metric(t("本页断线", "Interruptions on this page"), String(stats.drops));
    if (stats.restoredAt !== undefined) metric(t("最近恢复", "Last reconnect"), formatTime(stats.restoredAt));
    if (stats.failure) {
      metric(t("上次异常", "Last issue"), formatTime(stats.failure.at));
      if (online)
        lines.append(
          el(
            "p",
            "diagnostic-note",
            advice(
              stats.failure.code,
              stats.restoredAt !== undefined && stats.restoredAt >= stats.failure.at,
            ),
          ),
        );
    }
  }
  function render(d: Diagnostics) {
    const share = o.catalog().sharing;
    lines.replaceChildren();
    signal(true, d);
    metric("Pocket · Web", webVersion);
    metric("Pocket · Host", d.version + msg(" · 已连接"), d.version !== webVersion);
    connectionRows();
    metric(msg("原生 OMP"), d.omp || msg("未响应"), !d.omp);
    if (d.linked !== undefined) metric(t("已接入会话", "Linked sessions"), String(d.linked));
    if (share) metric(t("本机分享", "Local sharing"), stageHint(share));
    if (d.pending !== undefined) metric(t("中继待接入", "Relay pending"), String(d.pending));
    if (d.uptime !== undefined) {
      const minutes = Math.floor(d.uptime / 60);
      metric(
        t("主机服务已运行", "Service uptime"),
        minutes < 1
          ? d.uptime + "s"
          : minutes < 60
            ? minutes + "m"
            : Math.floor(minutes / 60) + "h " + (minutes % 60) + "m",
      );
    }
    metric(msg("默认新建"), d.mode ? msg("Mac 原生") : msg("隔离工作区"));
    metric(msg("连接设备"), String(o.catalog().client?.connected ?? 1));
    metric(
      msg("防止空闲睡眠"),
      d.error === "power"
        ? msg("未能启用")
        : d.awake
          ? msg("生效中")
          : d.keepAwake
            ? msg("待命")
            : msg("关闭"),
      !!d.error,
    );
    if (d.skills !== undefined) {
      metric(msg("技能"), String(d.skills));
      if (d.sessionOnly) metric(msg("工具清单"), msg("仅会话命令，来源未标明"));
      if (d.commands.length) metric(msg("命令行"), d.commands.join(" · "));
      for (const [name, count] of d.services) metric(name, quantity(count, " 个工具"));
    } else metric(msg("工具清单"), msg("不可用"));
    if (d.searchOutdated) {
      metric(msg("外部检索"), msg("入口已关闭"), true);
      lines.append(
        el(
          "p",
          "file-note",
          msg("电脑上的检索客户端换了版本，这版 OMP Pocket 核对不了权限。请更新 OMP Pocket。"),
        ),
      );
    }
    probe.hidden = !d.searchTitle;
    probe.textContent = d.searchTitle ? msg("测试 ") + d.searchTitle + msg(" 语义检索") : "";
    if (d.probe && d.searchTitle) {
      const desc =
        d.probe === "ready"
          ? msg("语义命中")
          : d.probe === "keyword"
            ? msg("关键词降级")
            : d.probe === "unavailable"
              ? msg("连接失败")
              : msg("待核对");
      metric(d.searchTitle, desc, d.probe !== "ready");
      if (d.reason) lines.append(el("p", "file-note", uiLabel(d.reason)));
      if (d.probe === "keyword")
        lines.append(
          el("p", "file-note", msg("当前可查关键词，近义表达可能漏掉。可尝试项目原名或记录编号。")),
        );
    }
  }
  async function check(remote = false) {
    const id = ++generation;
    const valid = () => id === generation && o.visible() && !health.hidden && screen === cap() && canRead();
    showKeep();
    probe.hidden = true;
    probe.textContent = "";
    nav.hidden = !o.allowed();
    view.disabled = !o.demo && !canRead();
    report.hidden = o.demo;
    $("reportHint").hidden = o.demo;
    report.disabled = !o.allowed() || o.demo;
    summary.replaceChildren();
    last = undefined;
    if (!o.allowed() || o.demo) {
      lines.textContent = o.demo ? msg("离线演示不连接 Mac。") : msg("请先连接电脑。");
      return;
    }
    if (!canRead()) {
      signal(false);
      lines.replaceChildren();
      connectionRows(false);
      return;
    }
    if (remote) lines.textContent = msg("正在测试只读检索…");
    else lines.textContent = msg("正在检查 Mac 与 OMP…");
    loading = true;
    try {
      const begin = performance.now();
      await o.send({ op: "ping" });
      if (!valid()) return;
      linkStats.measure(performance.now() - begin);
      const d: Diagnostics = await o.send({ op: "health", probe: remote });
      if (!valid()) return;
      last = d;
      render(d);
    } catch {
      if (valid()) {
        linkStats.fault("probe");
        signal(false);
        lines.replaceChildren();
        connectionRows(false);
      }
    } finally {
      if (id === generation) loading = false;
    }
  }
  function open(selected = false) {
    clear();
    screen = cap();
    const detailOpen = selected && (o.demo || canRead());
    resources.hidden = !detailOpen;
    health.hidden = detailOpen;
    $("centerContent").scrollTop = 0;
    if (detailOpen) void detail.load();
    else void check();
  }
  function sync() {
    if (!o.visible()) return;
    if (screen !== cap()) return open(false);
    showKeep();
  }
  function refresh() {
    if (!resources.hidden) void detail.load();
    else if (!loading) void check();
  }
  view.onclick = () => {
    open(true);
    $("backHealth").focus({ preventScroll: true });
  };
  report.onclick = () => {
    if (o.visible() && o.allowed() && screen === cap() && !o.demo)
      void copy(
        diagnosticText(webVersion, hostName(), linkStats.snapshot(), o.online(), last, o.catalog().sharing),
      );
  };
  keep.onclick = async () => {
    const prior = generation;
    if (
      (await o.manage({ kind: "keepAwake", value: !o.catalog().library?.keepAwake })) &&
      prior === generation &&
      o.visible()
    )
      refresh();
  };
  probe.onclick = () => {
    if (!loading && o.visible() && canRead()) void check(true);
  };
  return { clear, open, sync, refresh };
}
