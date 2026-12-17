import { msg, uiLocale } from "./locale.ts";
import { $, el, glyph } from "./render.ts";
import { canDecode } from "./pixels.ts";
import type { Auxiliary } from "./center.ts";
import type { Room } from "./ui.ts";
import { type Delivery, bulkSize, deliveryLimit } from "../src/transfer.ts";

export const types: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  avif: "image/avif",
  heif: "image/heif",
  heic: "image/heic",
  webp: "image/webp",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
  txt: "text/plain",
  csv: "text/csv",
};
export const units = (bytes: number) =>
  bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + " MB" : Math.ceil(bytes / 1024) + " KB";
function button(title: string, run: () => void) {
  const v = el("button", "", title);
  v.type = "button";
  v.onclick = run;
  return v;
}
export type Transport = (q: Auxiliary, signal?: AbortSignal) => Promise<any>;
export async function verifiedFile(
  item: Delivery,
  owner: string,
  send: Transport,
  valid: () => boolean,
  progress: (n: number) => void,
  signal?: AbortSignal,
) {
  if (!Number.isSafeInteger(item.size) || item.size <= 0 || item.size > deliveryLimit) throw Error("size");
  const data = new Uint8Array(item.size);
  let expected = "";
  for (let offset = 0; offset < item.size; offset += bulkSize) {
    if (signal?.aborted || !valid()) throw Error("closed");
    const start = performance.now();
    const res = await send({ op: "download", room: owner, key: item.key, offset }, signal);
    if (!valid() || signal?.aborted) throw Error("closed");
    if (
      res.key !== item.key ||
      res.offset !== offset ||
      !(res.bytes instanceof Uint8Array) ||
      res.bytes.length !== Math.min(item.size - offset, bulkSize)
    )
      throw Error("size");
    data.set(res.bytes, offset);
    const delay = 35 - (performance.now() - start);
    if (delay > 0 && offset + res.bytes.length < item.size) await new Promise((r) => setTimeout(r, delay));
    expected = res.checksum;
    progress(offset + res.bytes.length);
  }
  const actual = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  if (!valid() || actual !== expected) throw Error("checksum");
  const mime = types[item.name.split(".").at(-1)!.toLowerCase()] ?? "application/octet-stream";
  return new File([data], item.name, { type: mime, lastModified: item.modified });
}
export function downloads(
  room: () => Room | undefined,
  allowed: () => boolean,
  send: Transport,
  note: (s: string) => void,
  preview: (item: Delivery, ready?: File) => void,
) {
  const box = $("getContent"),
    hint = $("getLocation");
  let generation = 0,
    owner = "",
    url = "";
  let transfer: AbortController | undefined;
  function clear() {
    transfer?.abort();
    transfer = undefined;
    generation++;
    owner = "";
    box.querySelector("img")?.removeAttribute("src");
    box.replaceChildren();
    if (url) URL.revokeObjectURL(url);
    url = "";
  }
  function unavailable() {
    return !room()
      ? msg("先选择一个工作会话。")
      : !allowed()
        ? msg("请先在本机接手控制。")
        : room()?.access !== "control" || room()?.lab
          ? msg("仅可从能操作的正式会话取回文件。")
          : "";
  }
  const valid = (id: number) => id === generation && room()?.id === owner && !unavailable();
  function watch() {
    if (owner && (owner !== room()?.id || unavailable())) {
      clear();
      hint.textContent = msg("会话或权限已变化，请刷新。");
    }
  }
  async function receive(item: Delivery) {
    const id = ++generation;
    const group = el("div", "receive");
    const status = el("p", "", item.name),
      progress = el("progress", ""),
      value = el("small", "", "0%");
    progress.max = item.size;
    progress.value = 0;
    group.append(
      status,
      progress,
      value,
      button(msg("取消"), () => void list()),
    );
    box.replaceChildren(group);
    note("");
    try {
      transfer = new AbortController();
      const file = await verifiedFile(
        item,
        owner,
        send,
        () => valid(id),
        (n) => {
          progress.value = n;
          value.textContent = Math.floor((n / item.size) * 100) + "%";
        },
        transfer.signal,
      );
      if (!valid(id)) return;
      const mime = file.type;
      url = URL.createObjectURL(file);
      const actions = el("div", "getActions");
      const save = el("a", "getPrimary", msg("保存文件"));
      save.href = url;
      save.download = item.name;
      save.rel = "noopener noreferrer";
      if (mime.startsWith("image/") && (await canDecode(file))) {
        if (!valid(id)) return;
        const pic = el("img", "getPicture");
        pic.src = url;
        pic.alt = item.name;
        group.append(pic);
      }
      actions.append(button(msg("分栏预览"), () => preview(item, file)));
      actions.append(save);
      if (navigator.canShare?.({ files: [file] })) {
        actions.append(
          button(msg("分享"), async () => {
            try {
              await navigator.share({ files: [file] });
            } catch (e) {
              if (valid(id) && (!(e instanceof Error) || e.name !== "AbortError"))
                note(msg("此设备无法直接分享，请先保存。"));
            }
          }),
        );
      }
      group.replaceChildren(
        ...Array.from(group.querySelectorAll("img")),
        status,
        el("small", "", units(file.size) + msg(" · 校验通过")),
        actions,
        button(msg("返回列表"), () => void list()),
      );
    } catch {
      if (valid(id)) {
        box.replaceChildren(button(msg("重新加载"), () => void list()));
        note(msg("文件可能已变化或连接中断。请重新选择。"));
      }
    }
  }
  async function list() {
    clear();
    note("");
    const r = room(),
      problem = unavailable();
    if (!r || problem) {
      hint.textContent = problem;
      return;
    }
    hint.textContent =
      r.info?.kind === "workspace"
        ? msg("工作区根目录和 Pocket-Out · 单个文件最多 48 MB")
        : msg("当前项目的 Pocket-Out 文件夹 · 单个文件最多 48 MB");
    const id = generation;
    owner = r.id;
    box.textContent = msg("正在读取文件列表…");
    try {
      const result = await send({ op: "files", room: r.id });
      if (!valid(id)) return;
      box.replaceChildren();
      for (const f of result.files as Delivery[]) {
        const row = button("", () => void receive(f));
        row.className = "getFile";
        const content = el("span", "");
        const date = new Date(f.modified).toLocaleString(uiLocale(), {
          month: "numeric",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        });
        content.append(el("strong", "", f.name), el("small", "", (f.folder ? f.folder + " · " : "") + date));
        row.append(glyph("documents"), content, el("small", "", units(f.size)), glyph("saveIcon"));
        const pair = el("div", "file-pair"),
          side = button("", () => preview(f));
        side.title = msg("分栏预览");
        side.className = "open-output";
        side.setAttribute("aria-label", msg("预览 ") + f.name);
        side.append(glyph("split"));
        pair.append(row, side);
        box.append(pair);
      }
      if (!box.children.length)
        box.append(
          el(
            "p",
            "emptyNote",
            msg("还没有可取回的文件。可以让 OMP 把最终文档、图片或 ZIP 保存到当前目录的 Pocket-Out 文件夹。"),
          ),
        );
    } catch (e) {
      if (valid(id)) {
        box.replaceChildren();
        note(
          e instanceof Error && e.message === "noProject"
            ? msg("无法确认此会话的目录。请在 Mac 上取回。")
            : msg("读取未完成，请检查网络后刷新。"),
        );
      }
    }
  }
  return { list, clear, watch };
}
