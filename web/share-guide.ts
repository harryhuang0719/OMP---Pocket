import { el, glyph, copy } from "./render.ts";
import { hostName, isEnglish, msg } from "./locale.ts";
import type { ShareStatus } from "../src/desktop.ts";
import type { Catalog, Room } from "./ui.ts";

const t = (zh: string, en: string) => (isEnglish() ? en : zh);
export function stageHint(state: ShareStatus) {
  switch (state.stage) {
    case "idle":
      return t("等待本机分享", "Waiting for a local share");
    case "checking":
      return t("正在核对本机连接…", "Checking the local connection…");
    case "ready":
      return t("已接入", "Connected");
    case "welcoming":
      return t("正在等待 OMP 确认…", "Waiting for OMP to confirm…");
    case "timeout":
      return t("OMP 尚未确认，正在重新接入", "No reply from OMP yet. Reconnecting…");
    case "lsof":
      return t(
        "无法检查连接。请在主机运行 ./omp-pocket doctor",
        "Cannot inspect connections. Run ./omp-pocket doctor on the host.",
      );
    case "owner":
      return t(
        "尚未核实分享进程。请使用同一系统用户。",
        "Share owner not verified. Use the same OS account.",
      );
    case "registry":
      return t("暂时读不到 OMP 登记，正在重试", "Cannot read the OMP registry yet. Retrying…");
    case "missing":
      return t("已连中继，等待 OMP 登记", "Relay connected. Waiting for OMP registration…");
    case "relay":
      return t("请核对分享地址是否与下方一致", "Check that the relay address matches the one below.");
    case "link":
      return t("暂时无法取得连接，正在重试", "Cannot obtain the local link yet. Retrying…");
    case "changed":
      return t("分享已变化，正在重新核对", "The share changed. Checking again…");
  }
}

type Options = {
  catalog: () => Catalog;
  rooms: () => Room[];
  online: () => boolean;
  check: (epoch: number) => Promise<ShareStatus>;
  select: (id: string) => void;
};

// Only the loopback endpoint is copyable. Registration and authenticated
// room links stay on the host. The browser cannot supply a PID or address.
export function shareGuide(o: Options) {
  let node: HTMLElement | undefined,
    key = "",
    checking = false;
  const current = () => node?.isConnected;
  function draw() {
    const root = node;
    if (!root?.isConnected) return;
    const { relay, client, desktop, sharing } = o.catalog();
    const online = o.online();
    const enabled = !!desktop;
    const shared = o.rooms().filter((r) => !r.lab && r.info?.kind === "share" && !r.info.macKey);
    const stamp = JSON.stringify([
      hostName(),
      isEnglish(),
      relay,
      online,
      enabled,
      sharing,
      client?.epoch,
      client?.control,
      shared.map((r) => [r.id, r.alias, r.access]),
    ]);
    if (key === stamp) return;
    key = stamp;
    root.replaceChildren();
    const top = el("div", "share-head"),
      dismiss = el("button", "square");
    dismiss.type = "button";
    dismiss.setAttribute("aria-label", t("收起分享说明", "Close sharing guide"));
    dismiss.append(glyph("x"));
    dismiss.onclick = () => root.remove();
    top.append(
      glyph("pc"),
      el("strong", "", hostName() + " · " + (enabled ? t("主动分享", "Share a session") : msg("仅主动分享"))),
      dismiss,
    );
    root.append(top);
    if (!online || client?.control === false) {
      root.append(
        el(
          "p",
          "",
          !online
            ? t("正在重新连接主机。", "Reconnecting to the host.")
            : t("请先在这台设备上接手控制。", "Take control on this device first."),
        ),
      );
      return;
    }
    if (!relay || !/^ws:\/\/127\.0\.0\.1:\d{1,5}$/.test(relay)) {
      root.append(
        el(
          "p",
          "",
          t(
            "请在电脑上运行 ./omp-pocket share 查看本机命令。",
            "Run ./omp-pocket share on the host to get the local command.",
          ),
        ),
      );
      return;
    }
    if (!enabled) {
      const status = el("div", "share-state");
      const detail = el(
        "span",
        "",
        sharing ? stageHint(sharing) : t("此主机仅接受主动分享。", "This host accepts explicit shares only."),
      );
      status.append(detail);
      if (sharing && client?.control) {
        const retry = el("button", "share-refresh");
        retry.type = "button";
        retry.append(glyph("refreshIcon"), t("重新检查", "Check again"));
        retry.disabled = checking;
        retry.onclick = async () => {
          if (checking || client.epoch !== o.catalog().client?.epoch) return;
          checking = true;
          retry.disabled = true;
          detail.textContent = t("正在检查…", "Checking…");
          try {
            const state = await o.check(client.epoch);
            if (!root.isConnected || client.epoch !== o.catalog().client?.epoch) return;
            if (detail.isConnected)
              detail.textContent = state.pending
                ? stageHint(state)
                : state.connected
                  ? t("本机分享已接入", "Local share connected")
                  : t("已检查，等待本机分享", "Checked · Waiting for a share");
          } catch {
            if (detail.isConnected)
              detail.textContent = t("未能检查，请稍后重试", "Could not check. Try again shortly.");
          } finally {
            checking = false;
            const button = root.querySelector<HTMLButtonElement>(".share-refresh");
            if (button) button.disabled = false;
          }
        };
        status.append(retry);
      }
      if (sharing?.pending) status.classList.add("waiting");
      if (sharing?.stage === "ready") status.classList.add("ready");
      root.append(status);
      for (const room of shared) {
        const pick = el("button", "share-session");
        pick.type = "button";
        pick.append(
          el("span", "", room.alias),
          el("small", "", room.access === "view" ? msg("只读") : t("可控制", "Control")),
          glyph("right"),
        );
        pick.onclick = () => {
          if (o.catalog().client?.control && o.rooms().some((r) => r.id === room.id)) o.select(room.id);
        };
        root.append(pick);
      }
    }
    const where =
      hostName() === "WSL2"
        ? t("同一 WSL 发行版", "the same WSL distribution")
        : t("同一台电脑", "the same computer");
    root.append(
      el(
        "p",
        "",
        enabled
          ? t("请在原 OMP 会话里执行一条命令。", "Run one command in the original OMP session.")
          : t(
              "未开放本机历史。请在" + where + "的 OMP 中执行下方任一命令，分享后到会话列表查看。",
              "History is off. Run either command in OMP on " + where + ", then look in Sessions.",
            ),
      ),
    );
    for (const readOnly of [false, true]) {
      const cmd = "/collab " + (readOnly ? "view " : "") + relay;
      const b = el("button", "share-command");
      b.type = "button";
      b.setAttribute(
        "aria-label",
        readOnly
          ? t("复制只读分享命令", "Copy read-only command")
          : t("复制控制分享命令", "Copy control command"),
      );
      b.append(
        el("small", "", readOnly ? msg("只读") : t("控制", "Control")),
        el("code", "", cmd),
        glyph("copy"),
      );
      b.onclick = () => void copy(cmd);
      root.append(b);
    }
    root.append(
      el(
        "p",
        "share-foot",
        t(
          "点击复制完整命令。停止分享用 /collab stop。",
          "Tap to copy. Keep the address. End with /collab stop.",
        ),
      ),
    );
  }
  return {
    show() {
      const root = el("section", "share-guide");
      root.id = "shareGuide";
      node = root;
      key = "";
      document.getElementById("clientOut")!.replaceChildren(root);
      draw();
    },
    sync: () => {
      if (current()) draw();
      else node = undefined;
    },
  };
}
