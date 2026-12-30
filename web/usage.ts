import type { QuotaAccount, QuotaReport, QuotaWindow, SessionUsage } from "../src/usage-types.ts";
import type { Room } from "./ui.ts";
import { msg, uiLocale } from "./locale.ts";
import { el, glyph } from "./render.ts";

type Kind = "accounts" | "session";
type UsagePanel = { open(): void; sync(): void; close(): void };
const minute = 60_000;
const providers: Record<string, string> = {
  "openai-codex": "OpenAI Codex",
  anthropic: "Anthropic",
  openai: "OpenAI",
  "github-copilot": "GitHub Copilot",
  google: "Google",
  "google-gemini-cli": "Gemini CLI",
  "google-antigravity": "Google Antigravity",
  openrouter: "OpenRouter",
  mistral: "Mistral",
  xai: "xAI",
  deepseek: "DeepSeek",
  zai: "Z.ai",
  "kimi-coding": "Kimi Coding",
  minimax: "MiniMax",
};
function provider(id: string) {
  if (id === "other") return msg("其他");
  return Object.hasOwn(providers, id) ? providers[id] : id;
}
const note = (text: string, warn = false) => el("p", warn ? "usageWarn" : "usageNote", text);
function line(left: HTMLElement, right?: string) {
  const row = el("div", "usageLine");
  row.append(left);
  if (right) row.append(el("span", "usageNote", right));
  return row;
}
function meter(fraction: number) {
  const bar = el("div", "usageMeter"),
    fill = el("div", "");
  bar.setAttribute("aria-hidden", "true");
  fill.style.width = Math.max(0, Math.min(100, fraction * 100)) + "%";
  bar.append(fill);
  return bar;
}
function duration(ms: number) {
  const mins = Math.ceil(ms / minute),
    hours = Math.floor(mins / 60),
    days = Math.floor(hours / 24);
  const part = (value: number, unit: string) => (value ? value + unit : "");
  return [part(days, msg("天")), part(hours % 24, msg("小时")), part(mins % 60, msg("分"))]
    .filter(Boolean)
    .join(" ");
}
function formats() {
  const locale = uiLocale(),
    time = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }),
    number = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }),
    money = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 4 }),
    percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  return {
    locale,
    stamp: (at: number) => {
      const year = new Date(at).getFullYear();
      return (year === new Date().getFullYear() ? "" : year + " · ") + time.format(at);
    },
    count: (n?: number) => (n === undefined ? "—" : number.format(n)),
    usd: (n: number) => (n > 0 && n < 0.0001 ? "< $0.0001" : "$" + money.format(n)),
    percent: (n: number) => (n > 0 && n < 0.001 ? "<0.1%" : percent.format(n)),
  };
}
function windowName(w: QuotaWindow, index: number) {
  const names = {
    standard: msg("标准"),
    spark: "Spark",
    opus: "Opus",
    sonnet: "Sonnet",
    premium: msg("高级额度"),
    extra: msg("额外额度"),
    credits: msg("积分"),
    monthly: msg("每月"),
    daily: msg("每日"),
  };
  const label = w.meter && names[w.meter],
    span = w.durationMs && duration(w.durationMs);
  return [label, span].filter(Boolean).join(" · ") || msg("额度窗口") + " " + (index + 1);
}

export function usageCenter(o: {
  current: () => Room | undefined;
  grant: () => string;
  available: () => boolean;
  host: () => string;
  read: (kind: Kind, refresh: boolean, signal: AbortSignal) => Promise<any>;
  demo: boolean;
}) {
  let view: UsagePanel | undefined;

  function create() {
    const { id: roomId, access } = o.current() ?? {},
      grant = o.grant(),
      available = o.available(),
      host = o.host(),
      allowed = !!roomId && !!grant && available,
      controller = new AbortController();
    const panel = el("dialog", "pocket-sheet"),
      head = el("div", "rcHead"),
      title = el("h2", ""),
      refresh = el("button", "square"),
      dismiss = el("button", "square"),
      scroll = el("div", "sheet-scroll"),
      notice = el("p", "usageNote"),
      context = el("section", ""),
      session = el("section", ""),
      accounts = el("section", "");
    panel.id = "usageCenter";
    title.id = "usageTitle";
    refresh.id = "usageRefresh";
    dismiss.id = "usageClose";
    scroll.id = "usageScroll";
    notice.id = "usageNotice";
    context.id = "usageContext";
    session.id = "usageSession";
    accounts.id = "usageAccounts";
    panel.setAttribute("aria-labelledby", title.id);
    refresh.type = dismiss.type = "button";
    dismiss.autofocus = true;
    refresh.append(glyph("refreshIcon"));
    dismiss.append(glyph("x"));
    refresh.hidden = session.hidden = accounts.hidden = !allowed;
    scroll.tabIndex = 0;
    scroll.setAttribute("role", "region");
    notice.setAttribute("role", "status");
    head.append(title, refresh, dismiss);
    scroll.append(context, notice, accounts, session);
    panel.append(head, scroll);

    let format = formats(),
      report: QuotaReport | undefined,
      usage: SessionUsage | undefined,
      readAt = 0,
      timer = 0,
      lastContext = "";
    const pending = new Set<Kind>(),
      failed = new Set<Kind>(),
      clocks: ((now: number) => number)[] = [];

    function close() {
      if (controller.signal.aborted) return;
      view = undefined;
      controller.abort();
      window.clearTimeout(timer);
      clocks.length = 0;
      report = usage = undefined;
      panel.close();
      panel.remove();
      context.replaceChildren();
      session.replaceChildren();
      accounts.replaceChildren();
    }
    function valid() {
      if (controller.signal.aborted) return false;
      const room = o.current();
      if (
        panel.open &&
        roomId === room?.id &&
        access === room?.access &&
        grant === o.grant() &&
        available === o.available() &&
        host === o.host()
      )
        return true;
      close();
      return false;
    }
    function paintContext() {
      const info = o.current()?.info,
        used = info?.tokens ?? usage?.context,
        limit = info?.window ?? usage?.window,
        model = [info?.provider && provider(info.provider), info?.model].filter(Boolean).join(" · ");
      const key = `${format.locale}/${used}/${limit}/${model}`;
      if (key === lastContext) return;
      lastContext = key;
      const ratio = used !== undefined && limit ? used / limit : undefined;
      const label = used === undefined && limit ? msg("上下文上限") : msg("上下文已用");
      context.replaceChildren(line(el("h3", "", label), model));
      if (used === undefined && !limit) return context.append(note(msg("上下文用量未报告。")));
      const values = [used, limit].filter((n) => n !== undefined).map(format.count);
      context.append(
        line(
          el("strong", "usageValue", values.join(" / ") + " tokens"),
          ratio === undefined ? "" : format.percent(ratio),
        ),
      );
      if (ratio !== undefined) context.append(meter(ratio));
      if (used === undefined) context.append(note(msg("上下文用量未报告。")));
    }
    function status(kind: Kind, section: HTMLElement, hasData: boolean) {
      section.setAttribute("aria-busy", String(pending.has(kind)));
      if (failed.has(kind)) {
        const problem = hasData
          ? msg("刷新失败，仍显示上次记录。请检查连接。")
          : msg("读取失败。请核对连接，点刷新重试。");
        const error = note(problem, true);
        error.setAttribute("role", "alert");
        section.append(error);
      } else if (pending.has(kind) && !hasData) section.append(note(msg("读取中…")));
    }
    function metrics(items: [string, number | undefined][]) {
      const list = el("dl", "usageMetrics");
      for (const [label, value] of items) {
        const pair = el("div", "");
        pair.append(el("dt", "", label), el("dd", "", format.count(value)));
        list.append(pair);
      }
      session.append(list);
    }
    function paintSession() {
      const s = usage;
      const sources = {
        workspace: msg("工作区"),
        attached: msg("接入的会话"),
        snapshot: msg("会话快照"),
        unavailable: "",
      };
      const source = s && sources[s.source];
      session.replaceChildren(line(el("h3", "", msg("会话用量")), source));
      status("session", session, !!s);
      if (!s) return;
      if (s.source === "unavailable") return session.append(note(msg("会话未报告用量。")));
      if (s.partial) session.append(note(msg("仅统计部分会话记录。"), true));
      const tokens: [string, number | undefined][] = [
        [msg("输入"), s.input],
        [msg("输出"), s.output],
        [msg("缓存读取"), s.cacheRead],
        [msg("缓存写入"), s.cacheWrite],
      ];
      const calls: [string, number | undefined][] = [
        [msg("模型步骤"), s.requests],
        [msg("工具调用"), s.tools],
        [msg("用户提示"), s.prompts],
      ];
      // Cache counters can overlap input. Show the reported fields without adding them up.
      session.append(el("h4", "usageUnits", "Tokens"));
      metrics(tokens);
      metrics(calls);
      const cost = s.cost === undefined ? "—" : format.usd(s.cost) + " USD";
      session.append(line(el("span", "", msg("预估费用") + " " + cost), msg("以服务商账单为准。")));
      if (
        s.cost === undefined ||
        tokens.some(([, n]) => n === undefined) ||
        calls.some(([, n]) => n === undefined)
      )
        session.append(note(msg("— 表示未报告，并非零。")));
      const since = s.since ? msg("统计起点") + " " + format.stamp(s.since) + " · " : "";
      session.append(note(since + msg("读取时间") + " " + format.stamp(readAt)));
    }

    // Only the visible countdown and age labels tick. No polling or automatic refresh.
    function tick() {
      if (!valid()) return;
      const now = Date.now();
      let delay = Infinity;
      for (let i = clocks.length - 1; i >= 0; i--) {
        const next = clocks[i](now);
        if (next === Infinity) clocks.splice(i, 1);
        else delay = Math.min(delay, next);
      }
      if (clocks.length) timer = window.setTimeout(tick, Math.min(delay, 15 * minute));
    }
    function sample(node: HTMLElement, at: number) {
      const expires = at + 15 * minute;
      clocks.push((now) => {
        if (now < expires) return expires - now;
        node.append(" · ", el("span", "usageWarn", msg("已超过 15 分钟")));
        return Infinity;
      });
    }
    function quota(w: QuotaWindow, index: number) {
      const block = el("div", "usageWindow"),
        amount = el("strong", "usageValue"),
        label = el("span", "", windowName(w, index)),
        head = line(label);
      const { remaining, limit, resetsAt, unit } = w;
      const total = unit === "percent" ? 100 : limit;
      const fraction =
        w.remainingFraction ?? (remaining !== undefined && total ? remaining / total : undefined);
      const warning =
        w.status === "limited"
          ? msg("已限流")
          : fraction !== undefined && fraction <= 0.1
            ? msg("额度较低")
            : w.status === "warning"
              ? msg("服务商预警")
              : "";
      const units = { requests: msg("请求"), tokens: "Tokens", credits: msg("积分"), usd: "USD" };
      const count = unit === "usd" ? format.usd : format.count;
      const raw =
        remaining !== undefined && unit !== "percent"
          ? count(remaining) + (limit ? " / " + count(limit) : "") + (unit ? " " + units[unit] : "")
          : "";
      const value = fraction === undefined ? raw : format.percent(fraction);
      amount.textContent = value ? msg("剩余") + " " + value : msg("剩余额度未知");
      if (warning) {
        block.classList.add("usageLow");
        label.append(" · ", el("span", "usageWarn", warning));
      }
      head.append(amount);
      block.append(head);
      if (fraction !== undefined) {
        block.append(meter(fraction));
        if (raw) block.append(note(raw));
      }
      if (!resetsAt) block.append(note(msg("重置时间未知")));
      else {
        const reset = note(""),
          stamp = format.stamp(resetsAt);
        block.append(reset);
        clocks.push((now) => {
          const left = resetsAt - now;
          if (left <= 0) {
            block.classList.remove("usageLow");
            block.classList.add("usageExpired");
            if (warning) label.textContent = windowName(w, index);
            if (value) amount.textContent = msg("上期剩余") + " " + value;
            reset.className = "usageWarn";
            reset.textContent = stamp + " · " + msg("已过重置时间，请刷新。");
            return Infinity;
          }
          const text = msg("距重置") + " " + duration(left) + " · " + stamp;
          if (reset.textContent !== text) reset.textContent = text;
          return left % minute || minute;
        });
      }
      return block;
    }
    function account(a: QuotaAccount) {
      const row = el("article", "usageAccount"),
        name = provider(a.provider) + " #" + a.number + (a.plan ? " · " + a.plan : ""),
        title = el("h4", "", name),
        head = line(title);
      if (a.active) head.append(el("strong", "usageActive", msg("当前使用")));
      if (a.state === "disabled") head.append(el("span", "usageNote", msg("已禁用")));
      if (a.state === "limited") {
        const status = el("span", "usageWarn", msg("已限流"));
        head.append(status);
        const affected = a.windows.filter((w) => w.status === "limited");
        if (affected.length && affected.every((w) => w.resetsAt)) {
          const ends = Math.max(...affected.map((w) => w.resetsAt!));
          clocks.push((now) => {
            if (now < ends) return ends - now;
            status.className = "usageNote";
            status.textContent = msg("上次记录已限流");
            return Infinity;
          });
        }
      }
      row.append(head);
      if (a.state === "unreported" || (!a.windows.length && a.state !== "disabled"))
        row.append(note(msg("未报告额度")));
      if (a.fetchedAt) {
        const fetched = note(msg("获取时间") + " " + format.stamp(a.fetchedAt));
        row.append(fetched);
        sample(fetched, a.fetchedAt);
      } else if (a.windows.length) row.append(note(msg("获取时间未知")));
      a.windows.forEach((w, index) => row.append(quota(w, index)));
      accounts.append(row);
    }
    function paintAccounts() {
      window.clearTimeout(timer);
      clocks.length = 0;
      const r = report,
        checked = r?.checkedAt ? msg("检查时间") + " " + format.stamp(r.checkedAt) : "",
        heading = line(el("h3", "", msg("账号额度")), checked);
      accounts.replaceChildren(heading);
      status("accounts", accounts, !!r);
      if (!r) return;
      if (checked) sample(heading.lastElementChild as HTMLElement, r.checkedAt);
      if (r.state === "unavailable") accounts.append(note(msg("暂时无法获取账号额度，请稍后刷新。"), true));
      else if (r.state === "empty" || !r.accounts.length)
        accounts.append(note(msg("未找到可查询额度的账号。")));
      if (r.state === "stale") accounts.append(note(msg("上次记录，可能已过期。请刷新。"), true));
      if (r.partial) accounts.append(note(msg("只显示部分账号或额度窗口。"), true));
      if (r.accounts.length && !r.accounts.some((a) => a.active))
        accounts.append(note(msg("未报告当前使用的账号。")));
      r.accounts.forEach(account);
      tick();
    }
    function state() {
      refresh.disabled = !!pending.size;
      refresh.setAttribute("aria-busy", String(refresh.disabled));
      if (allowed) {
        notice.textContent = pending.size ? msg("正在刷新用量…") : "";
        refresh.title = pending.size ? msg("正在刷新用量…") : msg("刷新用量");
      } else if (!o.demo && !navigator.onLine) {
        notice.textContent = msg("网络已断开。重新连接后再查看用量。");
      } else if (!available) {
        notice.textContent = msg("主机不支持用量查询。请先更新主机上的 Pocket。");
      } else {
        notice.textContent = msg("当前仅显示上下文。请连接主机并打开一条可写的正式会话，再查看用量。");
      }
    }
    function labels() {
      title.textContent = msg("用量中心");
      const subtitle = o.demo ? msg("离线示例") : host;
      if (subtitle) title.append(el("span", "usageNote", subtitle));
      refresh.title = msg("刷新用量");
      dismiss.title = msg("关闭用量中心");
      refresh.setAttribute("aria-label", refresh.title);
      dismiss.setAttribute("aria-label", dismiss.title);
      scroll.setAttribute("aria-label", msg("用量明细"));
      state();
    }
    async function load(kind: Kind, force: boolean) {
      if (!allowed || !valid()) return;
      try {
        const result = await o.read(kind, force, controller.signal);
        if (!valid()) return;
        if (kind === "accounts") report = result;
        else {
          usage = result;
          readAt = Date.now();
        }
      } catch {
        if (!valid()) return;
        failed.add(kind);
      }
      const y = scroll.scrollTop;
      pending.delete(kind);
      state();
      if (kind === "accounts") paintAccounts();
      else {
        paintContext();
        paintSession();
      }
      scroll.scrollTop = y;
    }
    function read(force: boolean) {
      if (!allowed || pending.size || !valid()) return;
      failed.clear();
      pending.add("accounts").add("session");
      state();
      session.setAttribute("aria-busy", "true");
      accounts.setAttribute("aria-busy", "true");
      if (!force) {
        paintSession();
        paintAccounts();
      }
      void load("accounts", force);
      void load("session", force);
    }
    function sync() {
      if (!valid()) return;
      if (format.locale === uiLocale()) return paintContext();
      format = formats();
      labels();
      paintContext();
      if (allowed) {
        paintSession();
        paintAccounts();
      }
    }
    function open() {
      labels();
      paintContext();
      document.body.append(panel);
      panel.showModal();
      read(false);
    }
    refresh.onclick = () => read(true);
    dismiss.onclick = close;
    panel.onclose = close;
    return { open, close, sync };
  }
  function open() {
    view?.sync();
    if (view) return;
    view = create();
    view.open();
  }
  return { open, sync: () => view?.sync(), close: () => view?.close() };
}
