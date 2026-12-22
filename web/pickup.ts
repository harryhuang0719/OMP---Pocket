import { base64url } from "jose";
import type { Auxiliary } from "./center.ts";
import type { Room, Catalog } from "./ui.ts";
import type { DraftOffer, DeviceChoice } from "../src/work-items.ts";
import type { ReviewData } from "./review-model.ts";
import { el, glyph, toast } from "./render.ts";
import { isEnglish } from "./locale.ts";

const t = (zh: string, en: string) => (isEnglish() ? en : zh);
type Transfer = { v: 1; draft?: string; review?: ReviewData };
type Directory = { peers: DeviceChoice[]; incoming: DraftOffer[]; sent: DraftOffer[] };
type Options = {
  catalog: () => Catalog;
  room: () => Room | undefined;
  draft: () => string;
  set: (text: string) => void;
  readReview: () => Promise<ReviewData | undefined>;
  saveReview: (data: ReviewData) => Promise<void>;
  request: (q: Auxiliary) => Promise<any>;
};
export function pickup(o: Options) {
  const panel = el("dialog", "transfer-sheet");
  panel.id = "transferSheet";
  panel.setAttribute("aria-labelledby", "pickupTitle");
  const header = el("div", "transfer-head"),
    heading = el("h2", ""),
    close = el("button", "square");
  heading.id = "pickupTitle";
  close.append(glyph("x"));
  close.type = "button";
  header.append(heading, close);
  const content = el("div", "transfer-body");
  panel.append(header, content);
  document.body.append(panel);
  const hint = (text: string) => content.append(el("p", "mc-note", text));
  let generation = 0,
    busy = false;
  function clear() {
    generation++;
    busy = false;
    content.replaceChildren();
  }
  panel.onclose = clear;
  close.onclick = () => panel.close();
  function cancel() {
    if (panel.open) panel.close();
    clear();
  }
  function button(title: string, icon: string, action: () => Promise<void>) {
    const b = el("button", "mc-option");
    b.append(glyph(icon), el("span", "", title), glyph("right"));
    const gen = generation;
    b.onclick = async () => {
      if (busy || gen !== generation || !panel.open) return;
      busy = true;
      try {
        await action();
      } catch (e) {
        if (gen !== generation || !panel.open) return;
        const msg = e instanceof Error ? e.message : "";
        content.replaceChildren();
        hint(
          msg === "draftConflict"
            ? t(
                "当前设备已有草稿或批注。请先处理，再接收。",
                "Keep or finish your existing draft or notes before importing.",
              )
            : msg === "transferPending"
              ? t("这台设备有一份待接收的内容，请先处理。", "A transfer is already waiting for this device.")
              : msg === "transferFull"
                ? t(
                    "内容过大，请减少批注或先清理未接收的内容。",
                    "Reduce the annotations or remove pending transfers first.",
                  )
                : msg === "busy"
                  ? t(
                      "还有发送中的内容。请核对回执后再试。",
                      "Check the outstanding delivery before trying again.",
                    )
                  : t(
                      "交接未完成，请确认会话、设备与控制权。",
                      "Check the session, device and control status, then try again.",
                    ),
        );
        button(t("重新检查", "Check again"), "refreshIcon", open);
      } finally {
        if (gen === generation) busy = false;
      }
    };
    content.append(b);
  }
  async function open() {
    const user = o.catalog().client,
      s = o.room();
    if (!user?.control || !s || s.lab || s.access !== "control") {
      toast(t("请先接手一条可控制的会话。", "Take control of a writable session first."));
      return;
    }
    clear();
    const gen = generation;
    const valid = () =>
      panel.open &&
      gen === generation &&
      o.room()?.id === s.id &&
      o.catalog().client?.id === user.id &&
      o.catalog().client?.epoch === user.epoch &&
      o.catalog().client?.control;
    const req = async (q: Record<string, unknown>) => {
      if (!valid()) throw Error("stale");
      const result = await o.request({ op: "exchange", epoch: user.epoch, room: s.id, ...q } as Auxiliary);
      if (!valid()) throw Error("stale");
      return result;
    };
    heading.textContent = t("设备接力", "Device handoff");
    close.setAttribute("aria-label", t("关闭", "Close"));
    if (!panel.open) panel.showModal();
    hint(t("正在核对配对设备…", "Checking paired devices…"));
    try {
      const directory: Directory = await req({ kind: "list" });
      const details = (x: DraftOffer) =>
        [
          x.sender,
          x.draft ? t("草稿", "Draft") : "",
          x.review ? t("批注与验收", "Review") : "",
          t("至 ", "Until ") +
            new Date(x.expires).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        ]
          .filter(Boolean)
          .join(" · ");
      content.replaceChildren();
      if (directory.incoming.length) content.append(el("h3", "", t("可以接收", "Incoming")));
      for (const offer of directory.incoming) {
        hint(details(offer));
        button(t("接收到当前会话", "Import into this session"), "saveIcon", async () => {
          if (offer.draft && o.draft().trim()) throw Error("draftConflict");
          let data = "";
          while (data.length < offer.size) {
            const p = await req({ kind: "read", id: offer.id, offset: data.length });
            if (
              p.size !== offer.size ||
              typeof p.data !== "string" ||
              !p.data.length ||
              data.length + p.data.length > offer.size ||
              offer.size > 24 * 1024 * 1024
            )
              throw Error("format");
            data += p.data;
          }
          const value = JSON.parse(
            new TextDecoder("utf-8", { fatal: true }).decode(base64url.decode(data)),
          ) as Transfer;
          if (
            value?.v !== 1 ||
            !!value.draft !== offer.draft ||
            !!value.review !== offer.review ||
            (value.draft !== undefined && (typeof value.draft !== "string" || value.draft.length > 32000))
          )
            throw Error("format");
          if (value.review) {
            // Image evidence is data only. It must never become a network request.
            JSON.stringify(value.review, (k, v) => {
              if (
                (k === "image" &&
                  v &&
                  !(
                    typeof v === "string" && /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(v)
                  )) ||
                k === "__proto__"
              )
                throw Error("format");
              return v;
            });
            if (await o.readReview()) throw Error("draftConflict");
          }
          if (!valid() || (value.draft && o.draft().trim())) throw Error("draftConflict");
          if (value.review) await o.saveReview(value.review);
          if (value.draft && valid() && !o.draft().trim()) o.set(value.draft);
          else if (value.draft) throw Error("draftConflict");
          let removed = true;
          try {
            await req({ kind: "remove", id: offer.id });
          } catch {
            removed = false;
          }
          if (!valid()) return;
          panel.close();
          toast(
            removed
              ? t("已接收，未发送给 OMP。", "Imported. Nothing was sent to OMP.")
              : t("已接收，主机副本会自动过期。", "Imported. The host copy will expire."),
          );
        });
        button(t("放弃接收", "Decline"), "x", async () => {
          await req({ kind: "remove", id: offer.id });
          await open();
        });
      }
      if (directory.sent.length) content.append(el("h3", "", t("等待对方接收", "Awaiting pickup")));
      for (const offer of directory.sent) {
        hint(details(offer));
        button(t("撤回", "Withdraw"), "x", async () => {
          await req({ kind: "remove", id: offer.id });
          await open();
        });
      }
      content.append(el("h3", "", t("发送一份副本", "Send a copy")));
      if (!directory.peers.length) {
        hint(
          t(
            "在第二台设备打开同一入口，申请编号。在主机上选择保留原设备并添加。",
            "Open this site on a second device, request a code, and add it on the host while keeping this device.",
          ),
        );
        return;
      }
      hint(
        t(
          "可交接文字草稿、批注与验收进度。主机加密暂存 15 分钟。接收端需接手同一会话。原稿保留，不含附件和审批。",
          "Share text, annotations and review progress. The host keeps an encrypted copy for 15 minutes. Take control of this session to import it. Originals stay here. Attachments and approvals are excluded.",
        ),
      );
      for (const p of directory.peers)
        button(p.label + " · " + p.id.slice(-4), "phoneIcon", async () => {
          const review = await o.readReview(),
            draft = o.draft().trim() ? o.draft() : undefined;
          if (!valid()) return;
          if (!review && !draft) {
            toast(t("当前没有可交接的草稿或批注。", "No draft or notes to hand off."));
            return;
          }
          content.replaceChildren();
          hint(
            [
              p.label,
              draft ? t("文字草稿", "Text draft") : "",
              review ? t("含批注与原版证据", "Includes annotations and original evidence") : "",
            ]
              .filter(Boolean)
              .join(" · "),
          );
          button(t("确认发送给这台设备", "Send to this device"), "arrow", async () => {
            const code = base64url.encode(new TextEncoder().encode(JSON.stringify({ v: 1, review, draft })));
            const { id, chunk } = await req({
              kind: "start",
              target: p.id,
              draft: !!draft,
              review: !!review,
              size: code.length,
            });
            if (!Number.isSafeInteger(chunk) || chunk <= 0 || chunk > 196608) throw Error("format");
            const progress = el("p", "mc-note");
            content.replaceChildren(progress);
            for (let at = 0; at < code.length; at += chunk) {
              const data = code.slice(at, at + chunk);
              progress.textContent = t("交接中 ", "Sending ") + Math.round((at / code.length) * 100) + "%";
              const reply = await req({ kind: "piece", id, offset: at, data });
              if (reply.offset !== at + data.length) throw Error("format");
            }
            await open();
          });
          button(t("返回", "Back"), "leftArrow", open);
        });
    } catch {
      if (valid()) {
        content.replaceChildren();
        hint(
          t(
            "请在两端使用 Pocket 2.0 并确认连接。",
            "Check the connection and use Pocket 2.0 on both devices.",
          ),
        );
      }
    }
  }
  return { open, cancel };
}
