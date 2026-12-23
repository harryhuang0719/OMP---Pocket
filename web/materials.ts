import { el, glyph, toast } from "./render.ts";
import { isEnglish, uiLocale } from "./locale.ts";
import { reader } from "./media.ts";
import { verifiedFile, units } from "./downloads.ts";
import { base64, sha } from "./uploads.ts";
import type { ProjectCard } from "../src/projects.ts";
import type { Auxiliary } from "./center.ts";
import type { Room } from "./ui.ts";
import { batchLimit, blockSize, countLimit, singleLimit } from "../src/transfer.ts";
import {
  intakeFolder,
  maxMaterialNote,
  materialTextLimit,
  validMaterialName,
  type Incoming,
  type Material,
  type MaterialDraft,
  type MaterialList,
  type MaterialRequest,
  type Origin,
  type SourceFile,
} from "../src/material-types.ts";

type Options = {
  pane: HTMLElement;
  project: ProjectCard;
  epoch: number;
  fromIntake: boolean;
  canPreviewIntake: boolean;
  demo: boolean;
  valid: () => boolean;
  send: (m: Auxiliary) => Promise<any>;
  stage: (id: string, items: MaterialDraft[]) => void;
  hasFiles: (id: string) => boolean;
  launch: (p: ProjectCard, title: string, epoch: number) => Promise<string>;
  rooms: () => Room[];
  current: () => Room | undefined;
  choose: (id: string) => void;
  finish: () => void;
};
type Input = { file?: File; name: string; size: number; id: string; via: Origin; as: SourceFile["as"] };
type Operation<T> = T extends unknown ? Omit<T, "op" | "project" | "epoch"> : never;
const t = (zh: string, en: string) => (isEnglish() ? en : zh);
const part = (s: Origin) =>
  s === "icloud" ? "iCloud" : s === "text" ? t("摘录", "Excerpt") : t("文件", "File");
const stamp = (ms: number) =>
  new Date(ms).toLocaleString(uiLocale(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
function action(label: string, icon: string, run: () => unknown, cls = "") {
  const b = el("button", cls);
  b.type = "button";
  if (icon) b.append(glyph(icon));
  b.append(el("span", "", label));
  b.onclick = () => void run();
  return b;
}
const caption = (text: string) => el("p", "mat-caption", text);
const empty = (title: string, desc: string) => {
  const box = el("div", "mat-empty");
  box.append(glyph("folder"), el("strong", "", title), caption(desc));
  return box;
};
function input(hint: string, area = false) {
  const box = area ? el("textarea", "") : el("input", "");
  box.placeholder = hint;
  box.setAttribute("aria-label", hint);
  box.autocomplete = "off";
  box.spellcheck = false;
  return box;
}
function errorMessage(e: unknown) {
  const code = e instanceof Error ? e.message : "";
  switch (code) {
    case "intakeDownload":
      return t(
        "Mac 未能下载。请检查 iCloud 或在访达中下载原件，再刷新。",
        "The Mac couldn't download this file. Check iCloud or download it in Finder, then refresh.",
      );
    case "intakePending":
      return t(
        "文件尚未下载到 Mac。请返回收件夹，点文件名下载。",
        "Not on the Mac yet. Return to intake and tap the file to download.",
      );
    case "intakeChanged":
      return t(
        "收件夹或文件已变化。等同步完成后刷新。",
        "The folder or file changed. Refresh after sync finishes.",
      );
    case "intakeOff":
      return t("收件夹已关闭。请在 Mac 核对。", "Intake is off. Check it on your Mac.");
    case "intakeLimit":
      return t("收件夹文件过多，请先在「文件」中整理。", "Organize the intake folder in Files first.");
    case "materialVersion":
      return t("有同名材料，请选择保留方式。", "Choose how to keep files with matching names.");
    case "materialQuota":
      return t("材料库空间不足，请先整理旧材料。", "The collection is full. Remove unneeded items first.");
    case "materialHistory":
      return t(
        "已保留这份材料的 40 条记录。未新增备注。",
        "All 40 source entries are in use. Note not added.",
      );
    case "materialsChanged":
      return t(
        "清单已变化，请返回刷新后重新选择。",
        "The collection changed. Go back, refresh and reselect.",
      );
    case "projectChanged":
    case "stale":
      return t(
        "项目或控制权已变化，请重新打开。",
        "The project or controller changed. Reopen the collection.",
      );
    case "fileDraft":
      return t("该会话已有附件或正在发送。请先处理。", "This session has attachments or a send in progress.");
    case "busy":
      return t("正在处理另一项操作，请稍后重试。", "Another operation is in progress. Try again soon.");
    case "uploadLimit":
    case "upload":
      return t("请检查文件大小，重新选择未传完的材料。", "Check sizes and reselect unfinished files.");
    case "checksum":
      return t("文件校验失败，未继续。", "File verification failed. Stopped.");
    case "uncertain":
    case "network":
      return t(
        "结果待核对。请刷新材料库或会话列表。",
        "Receipt unavailable. Check the collection or session list.",
      );
    default:
      return t("操作未完成，请核对连接与权限。", "Could not finish. Check the connection and permissions.");
  }
}
function problem(items: { size: number; name: string }[]) {
  if (
    items.length > countLimit ||
    items.some((x) => x.size <= 0 || x.size > singleLimit) ||
    items.reduce((s, x) => s + x.size, 0) > batchLimit
  )
    return t(
      "一次最多 4 件，单件 16 MB、合计 24 MB，不收空文件。",
      "Up to 4 nonempty items, 16 MB each, 24 MB total.",
    );
  if (items.some((x) => !validMaterialName(x.name)))
    return t(
      "文件名或类型不支持。请用常见文档、图片、文本或 ZIP。",
      "Unsupported name or type. Choose documents, images, text or ZIP.",
    );
  return "";
}
// File chunks, lists and previews share the host request limit with sync
// and other devices. Allow short bursts, leaving at least half the per-second
// allowance free. Remember only start times across panel closes.
const materialStarts: number[] = [];
async function acquireMaterialSlot(valid: () => boolean) {
  const interval = 250;
  while (valid()) {
    const now = performance.now();
    while (materialStarts.length && now - materialStarts[0] >= interval) materialStarts.shift();
    if (materialStarts.length < 6) {
      materialStarts.push(now);
      return;
    }
    await new Promise<void>((resolve) =>
      window.setTimeout(resolve, Math.ceil(interval - (now - materialStarts[0]))),
    );
  }
  throw Error("stale");
}

export function materialPanel(o: Options) {
  const { pane, project, epoch } = o;
  const banner = el("div", "mat-status"),
    content = el("div", "mat-content"),
    foot = el("div", "mat-foot"),
    pick = el("input", "");
  banner.setAttribute("role", "status");
  pick.type = "file";
  pick.multiple = true;
  pick.hidden = true;
  pick.id = "materialPicker";
  pane.replaceChildren(content, banner, foot, pick);
  const selected = new Set<string>();
  const cloudPick = new Set<string>();
  let showFiled = false,
    cloudTop = 0;
  let data: MaterialList = { revision: 0, items: [], cloud: false },
    step = "browse",
    serial = 0,
    busy = false,
    dirty = false,
    discard = false,
    query = "",
    filter = "recent",
    disposed = false;
  let cleanup: (() => void) | undefined;
  const live = (turn: number) => !disposed && turn === serial && o.valid();
  const speak = (s: string, warning = false) => {
    banner.textContent = s;
    banner.classList.toggle("warning", warning);
  };
  const call = async (v: Operation<MaterialRequest>, turn = serial) => {
    if (!o.demo) await acquireMaterialSlot(() => live(turn));
    if (!live(turn)) throw Error("stale");
    const res = await o.send({ op: "materials", project: project.id, epoch, ...v });
    if (!live(turn)) throw Error("stale");
    return res;
  };
  function layout(name: string) {
    serial++;
    cleanup?.();
    cleanup = undefined;
    pane.setAttribute("aria-busy", "false");
    step = name;
    busy = dirty = discard = false;
    pane.dataset.step = name;
    content.replaceChildren();
    foot.replaceChildren();
    content.inert = false;
    foot.inert = false;
    speak("");
    return serial;
  }
  function loading(v: boolean) {
    busy = v;
    content.inert = v;
    foot.inert = v;
    pane.setAttribute("aria-busy", String(v));
  }
  function guard() {
    if (busy) {
      speak(t("正在保存，请稍候。", "Saving. Please wait."));
      return true;
    }
    if (dirty && !discard) {
      discard = true;
      speak(t("再点一次离开，放弃本次未保存内容。", "Leave again to discard these unsaved changes."), true);
      return true;
    }
    return false;
  }
  const flag = () => {
    dirty = true;
    discard = false;
    speak("");
  };
  const choices = () => data.items.filter((x) => selected.has(x.id));
  function badge(x: Material) {
    const versions = data.items.filter(
      (y) => x.name.toLowerCase() === y.name.toLowerCase() && x.series !== y.series,
    );
    if (!versions.length) return "v" + x.version;
    let prefix = 4;
    while (
      prefix < x.series.length &&
      versions.some((y) => x.series.slice(0, prefix) === y.series.slice(0, prefix))
    )
      prefix++;
    return "v" + x.version + " · " + x.series.slice(0, prefix).toUpperCase();
  }
  function provenance(x: Material) {
    const h = x.history[0];
    return [part(h.via), stamp(h.at), h.note].filter(Boolean).join(" · ");
  }
  function identity(x: Material) {
    const row = el("div", "mat-identity");
    row.append(el("strong", "", x.name), el("small", "mat-rev", badge(x)), el("small", "", provenance(x)));
    return row;
  }
  function back() {
    if (guard()) return true;
    if (step === "browse" || step === "loading") return false;
    if (step === "confirmCloud" || step === "previewCloud") {
      void incoming();
      return true;
    }
    if (step === "savingError") {
      void refresh();
      return true;
    }
    browse();
    return true;
  }
  function destroy() {
    serial++;
    disposed = true;
    cleanup?.();
    pick.value = "";
    selected.clear();
    cloudPick.clear();
    data.items = [];
    pane.removeAttribute("aria-busy");
    delete pane.dataset.step;
  }
  async function refresh(message = "", startWithCloud = false) {
    cloudPick.clear();
    showFiled = false;
    cloudTop = 0;
    const turn = layout("loading");
    speak(t("正在读取材料…", "Loading materials…"));
    try {
      const value = await call({ kind: "list" }, turn);
      if (!live(turn)) return;
      data = value;
      selected.clear();
      if (startWithCloud) {
        await incoming();
        return;
      }
      browse(message);
    } catch (e) {
      if (!live(turn)) return;
      speak(errorMessage(e), true);
      foot.append(action(t("重试", "Retry"), "refreshIcon", () => refresh()));
    }
  }
  const selectButton = (name: string, checked: boolean, change: () => void) => {
    const b = action("", "tick", change, "mat-check");
    b.setAttribute("aria-label", t("选取 ", "Select ") + name);
    b.setAttribute("aria-pressed", String(checked));
    return b;
  };
  function summary(values: { size: number }[]) {
    return (
      (isEnglish() ? values.length + " selected" : "已选 " + values.length) +
      " · " +
      units(values.reduce((n, x) => n + x.size, 0))
    );
  }
  function browse(message = "", resetTop = 0) {
    layout("browse");
    const header = el("div", "mat-tools");
    const upload = action(t("加文件", "Files"), "clip", () => {
      pick.value = "";
      pick.click();
    });
    upload.id = "materialAdd";
    const jot = action(t("记摘录", "Text"), "annotate", () => editText());
    jot.id = "materialText";
    const cloud = action("iCloud", "folder", () => void incoming());
    cloud.id = "materialIntake";
    header.append(upload, jot, cloud);
    const search = el("div", "mat-search");
    const find = input(t("查找材料、备注", "Find files or notes")) as HTMLInputElement;
    find.type = "search";
    find.id = "materialSearch";
    find.value = query;
    const modes = el("select", "mat-filter");
    modes.setAttribute("aria-label", t("筛选材料", "Filter materials"));
    for (const [id, label] of [
      ["recent", t("最新版本", "Latest")],
      ["new", t("未使用", "Unused")],
      ["all", t("全部版本", "All versions")],
    ]) {
      modes.add(new Option(label, id));
    }
    modes.value = filter;
    search.append(glyph("search"), find, modes);
    const list = el("div", "mat-list");
    list.id = "materialList";
    const families = new Map<string, number>();
    for (const x of data.items) families.set(x.series, Math.max(x.version, families.get(x.series) ?? 0));
    function toolbar() {
      foot.replaceChildren();
      const picked = choices();
      if (picked.length) {
        const clear = action(t("取消", "Clear"), "", () => {
          selected.clear();
          renderList();
          speak("");
        });
        const remove = action(t("移除", "Remove"), "", () => removeItems(picked), "mat-danger");
        const use = action(
          t("加入草稿", "Draft") + " · " + picked.length,
          "",
          () => destination(picked),
          "mat-primary",
        );
        use.id = "materialUse";
        foot.append(clear, remove, use);
      } else {
        foot.append(
          el(
            "span",
            "mat-count",
            o.demo
              ? t("演示 · 仅本页", "Demo · This page only")
              : t("仅归档，不启动 OMP", "Filing runs no task"),
          ),
          action(t("刷新", "Refresh"), "refreshIcon", () => {
            void refresh();
          }),
        );
      }
    }
    function renderList() {
      const at = list.scrollTop;
      list.replaceChildren();
      const filtered = data.items.filter(
        (x) =>
          (filter === "all" || x.version === families.get(x.series)) &&
          (filter !== "new" || !x.used) &&
          [x.name, ...x.history.map((h) => h.note + " " + h.name)]
            .join(" ")
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      );
      if (!data.items.length)
        list.append(
          empty(
            t("项目材料", "Project materials"),
            t(
              "从「文件」添加文档，或粘贴聊天摘录。稍后再选会话。",
              "Add documents from Files or paste a chat excerpt. Choose a session later.",
            ),
          ),
        );
      else if (!filtered.length)
        list.append(caption(t("没有匹配项。试试全部版本。", "No results. Try All versions.")));
      else {
        const count = el(
          "div",
          "mat-section",
          selected.size ? summary(choices()) : t("项目材料", "Project materials") + " · " + filtered.length,
        );
        list.append(count);
      }
      for (const x of filtered) {
        const row = el("div", "mat-row");
        const toggle = selectButton([x.name, badge(x), provenance(x)].join(" · "), selected.has(x.id), () => {
          if (selected.has(x.id)) selected.delete(x.id);
          else {
            const why = problem([...choices(), x]);
            if (why) {
              speak(why, true);
              return;
            }
            selected.add(x.id);
          }
          speak("");
          renderList();
          list.querySelector<HTMLButtonElement>('[data-id="' + x.id + '"]')?.focus({ preventScroll: true });
        });
        toggle.dataset.id = x.id;
        const label = el("button", "mat-open");
        label.type = "button";
        const recent = x.history[0];
        const title = el("strong", "", x.name);
        const info = el("small", "", [part(recent.via), stamp(recent.at), units(x.size)].join(" · "));
        label.append(title, el("small", "mat-rev", badge(x)), info);
        const note = recent.note;
        if (note) label.append(el("span", "mat-note", note));
        label.append(glyph("right"));
        label.onclick = () => detail(x, list.scrollTop);
        row.append(toggle, label);
        list.append(row);
      }
      list.scrollTop = at;
      toolbar();
    }
    find.oninput = () => {
      query = find.value;
      list.scrollTop = 0;
      renderList();
    };
    modes.onchange = () => {
      filter = modes.value;
      list.scrollTop = 0;
      renderList();
    };
    content.append(header, search, list);
    renderList();
    list.scrollTop = resetTop;
    speak(message);
  }
  pick.onchange = () => {
    const batch = Array.from(pick.files ?? []);
    pick.value = "";
    if (o.valid() && !disposed && step === "browse" && batch.length) addFiles(batch);
  };
  function addFiles(files: File[]) {
    const why = problem(files);
    if (why) return speak(why, true);
    const entries = files.map((file) => ({
      file,
      name: file.name.normalize("NFC"),
      id: crypto.randomUUID(),
      via: "file" as const,
      as: "auto" as const,
      size: file.size,
    }));
    edit(entries);
  }
  content.addEventListener("dragover", (e) => {
    if (step === "browse" && e.dataTransfer?.types.includes("Files")) e.preventDefault();
  });
  content.addEventListener("drop", (e) => {
    if (step !== "browse" || !e.dataTransfer?.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    addFiles(Array.from(e.dataTransfer.files));
  });
  function editText() {
    layout("text");
    const form = el("div", "mat-form sheet-scroll"),
      name = input(t("标题（可选）", "Title (optional)")) as HTMLInputElement;
    name.maxLength = 75;
    const text = input(
      t("粘贴原话、链接或要点", "Paste a message, link or note"),
      true,
    ) as HTMLTextAreaElement;
    text.id = "materialExcerpt";
    text.rows = 6;
    text.maxLength = materialTextLimit;
    const note = input(t("来源或备注（可选）", "Source or note (optional)"));
    note.maxLength = maxMaterialNote;
    note.id = "materialNote";
    const add = action(
      t("保存摘录", "Save excerpt"),
      "",
      () => {
        if (!text.value.trim() || busy) return;
        const now = new Date(),
          digits = (n: number) => String(n).padStart(2, "0");
        const stem =
          name.value.trim().normalize("NFC") ||
          t("摘录", "Excerpt") +
            " " +
            digits(now.getMonth() + 1) +
            "-" +
            digits(now.getDate()) +
            " " +
            digits(now.getHours()) +
            digits(now.getMinutes()) +
            digits(now.getSeconds());
        const file = new File([text.value], stem.replace(/\.txt$/i, "") + ".txt", { type: "text/plain" });
        const why = problem([file]);
        if (why) return speak(why, true);
        if (file.size > materialTextLimit)
          return speak(t("文字过长，请拆分摘录。", "Split this long excerpt into smaller notes."), true);
        const item: Input = {
          file,
          via: "text",
          name: file.name,
          id: crypto.randomUUID(),
          size: file.size,
          as: "auto",
        };
        if (collision(item, [])) edit([item], note.value);
        else void save([item], note.value);
      },
      "mat-primary",
    );
    add.id = "materialSave";
    add.disabled = true;
    for (const i of [name, text, note])
      i.oninput = () => {
        flag();
        add.disabled = !text.value.trim();
      };
    form.append(
      el("h3", "", t("文字摘录", "Text excerpt")),
      name,
      text,
      note,
      caption(t("仅保存为文本。链接不会自动打开。", "Saved as plain text. Links stay closed.")),
    );
    content.append(form);
    foot.append(el("span", "mat-count", project.name), add);
    text.focus({ preventScroll: true });
  }
  function collision(item: Input, prior: Input[]) {
    const eq = (v: { name: string }) => v.name.toLowerCase() === item.name.toLowerCase();
    return prior.some(eq) || data.items.some(eq);
  }
  function edit(items: Input[], originalNote = "") {
    layout(items[0]?.via === "icloud" ? "confirmCloud" : "confirm");
    const form = el("div", "mat-form sheet-scroll");
    form.append(el("h3", "", t("核对材料", "Review import")));
    const note = input(t("来源或备注（可选）", "Source or note (optional)"));
    note.id = "materialNote";
    note.value = originalNote;
    note.maxLength = maxMaterialNote;
    note.oninput = flag;
    const saveButton = action(
      t("确认归档", "Save to project"),
      "",
      () => void save(items, note.value),
      "mat-primary",
    );
    saveButton.id = "materialSave";
    const review = () => {
      saveButton.disabled = items.some((it, i) => collision(it, items.slice(0, i)) && it.as === "auto");
    };
    items.forEach((item, i) => {
      const line = el("div", "mat-review");
      line.append(
        glyph(item.via === "text" ? "annotate" : "documents"),
        el("strong", "", item.name),
        el("small", "", units(item.size)),
      );
      form.append(line);
      if (collision(item, items.slice(0, i))) {
        const select = el("select", "mat-version");
        select.setAttribute("aria-label", item.name + " · " + t("同名材料", "Matching filename"));
        select.add(new Option(t("同名文件，选择保留方式", "Same name – choose a version"), "auto"));
        select.add(new Option(t("作为新版，保留原件", "New version of latest match"), "version"));
        select.add(new Option(t("作为独立材料", "Keep separate"), "separate"));
        select.value = item.as;
        select.onchange = () => {
          item.as = select.value as SourceFile["as"];
          review();
          flag();
        };
        form.append(select);
      }
    });
    form.append(
      note,
      caption(
        o.demo
          ? t("离线示例，刷新后清除。", "Offline demo. Cleared on refresh.")
          : t(
              "相同内容只存一份，来源和备注会保留。原件不变。",
              "Identical content keeps one copy and all source notes. Originals stay untouched.",
            ),
      ),
    );
    content.append(form);
    foot.append(el("span", "mat-count", summary(items)), saveButton);
    review();
    if (originalNote || items.some((i) => i.via !== "icloud")) dirty = true;
  }
  async function save(items: Input[], note: string) {
    if (!o.valid() || busy || disposed) return;
    const turn = serial;
    const tx = crypto.randomUUID();
    let committing = false;
    loading(true);
    const ids = items.filter((x) => x.file).map((x) => x.id);
    try {
      const total = items.reduce((n, x) => n + (x.file?.size ?? 0), 0);
      let done = 0;
      for (const x of items) {
        if (!x.file) continue;
        const body = await x.file.arrayBuffer(),
          hash = await sha(body);
        for (let offset = 0; offset < body.byteLength; offset += blockSize) {
          const raw = new Uint8Array(body, offset, Math.min(blockSize, body.byteLength - offset));
          const q = {
            kind: "piece" as const,
            id: x.id,
            name: x.name,
            size: x.size,
            hash,
            offset,
            data: base64(raw),
          };
          const progress = await call(q, turn).catch((e) => {
            if (!live(turn) || !(e instanceof Error) || e.message !== "uncertain") throw e;
            return call(q, turn);
          });
          if (progress?.offset < offset + raw.length) throw Error("upload");
          if (!live(turn)) return;
          done += raw.length;
          speak(t("上传", "Upload") + " · " + Math.floor((100 * done) / total) + "%");
        }
      }
      if (!live(turn)) return;
      speak(t("正在核对并保存…", "Verifying and saving…"));
      committing = true;
      const q = {
        kind: "save" as const,
        tx,
        revision: data.revision,
        note,
        entries: items.map(({ via, id, as }) => ({ via, id, as })),
      };
      const result = await call(q, turn).catch((e) => {
        if (!live(turn) || !(e instanceof Error) || e.message !== "uncertain") throw e;
        return call(q, turn);
      });
      if (!live(turn)) return;
      filter = "recent";
      query = "";
      await refresh(
        result.duplicates
          ? t("已归档，重复内容已合并。", "Saved. Identical content was merged.")
          : t("已归档 · ", "Saved · ") + items.length,
      );
    } catch (e) {
      if (!live(turn)) return;
      if (ids.length) void call({ kind: "discard", ids }, turn).catch(() => {});
      if (
        committing &&
        e instanceof Error &&
        ["network", "uncertain", "closed", "unknown"].includes(e.message)
      ) {
        layout("savingError");
        foot.append(action(t("查看材料库", "Check collection"), "refreshIcon", () => refresh()));
      }
      speak(errorMessage(e), true);
    } finally {
      if (!disposed) loading(false);
    }
  }
  async function incoming() {
    const turn = layout("incoming");
    const label = el("div", "mat-section", t("iCloud 收件", "iCloud intake"));
    const list = el("div", "mat-list");
    content.append(label, list);
    if (!data.cloud) {
      list.append(
        caption(
          t(
            "仅支持 Mac。请在安装目录运行以下命令启用专用收件夹。",
            "Mac only. Enable the dedicated intake folder from the install directory.",
          ),
        ),
        el("code", "mat-code", "./omp-pocket intake on"),
        caption(
          t(
            "仅放入允许通过 iCloud 同步的副本。也可直接用「加文件」。",
            "Use only copies suitable for iCloud. You can always add files directly.",
          ),
        ),
      );
      foot.append(action(t("返回材料", "Back to materials"), "leftArrow", () => browse()));
      return;
    }
    list.append(caption(t("正在核对收件夹…", "Checking folder…")));
    const picked = cloudPick;
    try {
      const response = await call({ kind: "incoming" }, turn);
      if (!live(turn)) return;
      const entries: Incoming[] = response.items;
      let changed = false;
      for (const id of picked)
        if (!entries.some((x) => x.id === id && (showFiled || !x.filed) && !x.needsDownload)) {
          picked.delete(id);
          changed = true;
        }
      if (changed)
        speak(t("有文件已变化，已取消该项选择。", "Changed files were deselected. Please review."), true);
      const reveal = action("", "", () => {
        showFiled = !showFiled;
        draw();
      });
      const next = action(
        t("下一步", "Next"),
        "right",
        () => {
          const batch = entries.filter((x) => picked.has(x.id));
          if (!batch.length || problem(batch)) return;
          cloudTop = list.scrollTop;
          edit(batch.map((x) => ({ id: x.id, name: x.name, size: x.size, via: "icloud", as: "auto" })));
        },
        "mat-primary",
      );
      next.id = "intakeNext";
      function draw() {
        const top = list.scrollTop;
        list.replaceChildren();
        const visible = entries.filter((x) => showFiled || !x.filed);
        const filed = entries.length - entries.filter((x) => !x.filed).length;
        label.textContent =
          (o.demo ? t("iCloud 示例", "iCloud sample") : t("iCloud 收件", "iCloud intake")) +
          " · " +
          visible.length;
        if (!visible.length)
          list.append(
            empty(
              t("暂无待归档文件", "No pending files"),
              t(
                "在「文件」中将非敏感副本存到下面的文件夹。",
                "Save a non-sensitive copy in Files to the folder below.",
              ),
            ),
          );
        list.append(
          el(
            "small",
            "mat-code",
            t("iCloud 云盘 › 快捷指令 › ", "iCloud Drive › Shortcuts › ") + intakeFolder,
          ),
        );
        if (visible.length && o.canPreviewIntake)
          list.append(
            caption(
              t(
                "点文件名预览。勾选后，点「下一步」确认。",
                "Tap a name to preview. Select items, then tap Next.",
              ),
            ),
          );
        if (!o.demo)
          list.append(caption(t("仅放可经 iCloud 同步的副本。", "Only use copies suitable for iCloud.")));
        if (response.skipped)
          list.append(
            caption(
              t("已跳过空文件、超限或不支持的项目 · ", "Skipped empty, large or unsupported items · ") +
                response.skipped,
            ),
          );
        for (const item of visible) {
          const row = el("div", "mat-row");
          const toggle = () => {
            if (picked.has(item.id)) picked.delete(item.id);
            else {
              const why = problem([...entries.filter((x) => picked.has(x.id)), item]);
              if (why) return speak(why, true);
              picked.add(item.id);
            }
            speak("");
            draw();
          };
          const open = () => {
            if (!o.canPreviewIntake) return toggle();
            cloudTop = list.scrollTop;
            void previewIncoming(item, entries);
          };
          const desc = action(item.name, "", open, "mat-open");
          if (o.canPreviewIntake) {
            desc.setAttribute(
              "aria-label",
              (item.needsDownload ? t("下载并预览 ", "Download and preview ") : t("预览 ", "Preview ")) +
                item.name,
            );
            desc.append(glyph("right"));
          }
          desc.append(
            el(
              "small",
              "",
              [
                item.needsDownload ? t("下载到 Mac 后预览", "Download to Mac to preview") : "",
                units(item.size),
                item.needsDownload ? "" : stamp(item.modified),
                item.filed ? t("已收过", "Filed") : "",
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          );
          if (item.needsDownload && o.canPreviewIntake) {
            const download = action("", "saveIcon", open, "cloud-download");
            download.setAttribute("aria-label", t("下载到 Mac ", "Download to Mac ") + item.name);
            row.classList.add("cloud-waiting");
            row.append(download, desc);
          } else row.append(selectButton(item.name, picked.has(item.id), toggle), desc);
          list.append(row);
        }
        list.scrollTop = top;
        reveal.hidden = !filed;
        reveal.textContent = showFiled ? t("只看待收", "Pending") : t("含已收", "Show filed");
        next.disabled = !picked.size;
        next.textContent = t("下一步", "Next") + (picked.size ? " · " + picked.size : "");
        if (picked.size) reveal.disabled = true;
        else reveal.disabled = false;
      }
      foot.append(
        action(t("刷新", "Refresh"), "refreshIcon", () => {
          cloudTop = list.scrollTop;
          void incoming();
        }),
        reveal,
        next,
      );
      draw();
      list.scrollTop = cloudTop;
    } catch (e) {
      if (live(turn)) {
        list.replaceChildren();
        speak(errorMessage(e), true);
        foot.append(action(t("刷新收件夹", "Refresh intake"), "refreshIcon", () => incoming()));
      }
    }
  }
  async function previewIncoming(original: Incoming, all: Incoming[]) {
    const turn = layout("previewCloud");
    const header = el("div", "mat-file");
    header.append(el("strong", "", original.name), el("small", "", units(original.size)));
    const scroll = el("div", "mat-preview"),
      pages = el("div", "mat-pages"),
      body = el("div", "mat-body");
    pages.hidden = true;
    scroll.append(body);
    content.append(header, pages, scroll);
    function recover(note: string) {
      if (!live(turn)) return;
      body.replaceChildren(caption(note));
      foot.replaceChildren(action(t("刷新收件夹", "Refresh intake"), "refreshIcon", () => incoming()));
    }
    let id = original.id;
    if (original.needsDownload) {
      body.textContent = t("正在从 iCloud 下载到 Mac…", "Downloading from iCloud to your Mac…");
      try {
        const v = await call({ kind: "prepareIncoming", id }, turn);
        if (!live(turn)) return;
        if (!v.ready || !v.id) {
          recover(
            t(
              "Mac 已请求下载。文件就绪后，刷新收件夹即可预览。",
              "Download requested. Refresh intake when the Mac has the file.",
            ),
          );
          return;
        }
        id = v.id;
      } catch (e) {
        recover(errorMessage(e));
        return;
      }
    }
    const item = { ...original, id, needsDownload: undefined };
    const toggle = action(
      cloudPick.has(id) ? t("取消选取", "Deselect") : t("选取", "Select"),
      "tick",
      () => {
        if (!live(turn)) return;
        if (cloudPick.has(id)) cloudPick.delete(id);
        else {
          const hint = problem([...all.filter((x) => cloudPick.has(x.id)), item]);
          if (hint) return speak(hint, true);
          cloudPick.add(id);
        }
        void incoming();
      },
      "mat-primary",
    );
    toggle.id = "intakeSelect";
    toggle.disabled = true;
    foot.append(
      el("span", "mat-count", original.filed ? t("已收过", "Filed") : t("尚未归档", "Not filed")),
      toggle,
    );
    showDocument(
      { key: id, name: item.name, folder: "", size: item.size, modified: item.modified },
      turn,
      body,
      scroll,
      pages,
      toggle,
      true,
    );
  }
  function detail(x: Material, top: number) {
    const turn = layout("detail");
    const header = el("div", "mat-file");
    const latest = data.items.some((y) => y.series === x.series && y.version > x.version);
    header.append(
      el("strong", "", x.name),
      el(
        "small",
        "",
        badge(x) + " · " + units(x.size) + (latest ? t(" · 已有新版", " · Newer version available") : ""),
      ),
    );
    const scroll = el("div", "mat-preview"),
      pages = el("div", "mat-pages"),
      body = el("div", "mat-body");
    pages.hidden = true;
    const history = el("details", "mat-history");
    const last = x.history[0];
    history.append(
      el(
        "summary",
        "",
        part(last.via) +
          " · " +
          stamp(last.at) +
          " · " +
          t("来源与备注", "Source notes") +
          " (" +
          (x.historyCount ?? x.history.length) +
          ")",
      ),
    );
    function showNotes(records: Material["history"]) {
      for (const h of records) {
        const head = el(
          "small",
          "",
          part(h.via) + " · " + stamp(h.at) + (h.name !== x.name ? " · " + h.name : ""),
        );
        history.append(head);
        if (h.note) history.append(caption(h.note));
      }
    }
    showNotes(x.history);
    if ((x.historyCount ?? 0) > x.history.length) {
      history.ontoggle = () => {
        if (!history.open) return;
        void call({ kind: "history", id: x.id }, turn)
          .then((result) => {
            if (!live(turn)) return;
            const title = history.firstElementChild!;
            history.replaceChildren(title);
            showNotes(result.history);
            history.ontoggle = null;
          })
          .catch((e) => {
            if (live(turn)) speak(errorMessage(e), true);
          });
      };
    }
    scroll.append(body, history);
    content.append(header, pages, scroll);
    const toggle = action(
      selected.has(x.id) ? t("取消选取", "Deselect") : t("选取", "Select"),
      "tick",
      () => {
        if (selected.has(x.id)) selected.delete(x.id);
        else {
          const why = problem([...choices(), x]);
          if (why) return speak(why, true);
          selected.add(x.id);
        }
        browse("", top);
      },
      "mat-primary",
    );
    foot.append(toggle);
    showDocument(
      { key: x.id, name: x.name, size: x.size, folder: "", modified: x.added },
      turn,
      body,
      scroll,
      pages,
      toggle,
      false,
    );
  }
  function showDocument(
    item: import("../src/transfer.ts").Delivery,
    turn: number,
    body: HTMLElement,
    scroll: HTMLElement,
    pages: HTMLElement,
    toggle: HTMLButtonElement,
    intake: boolean,
  ) {
    const media = reader(
      body,
      () => live(turn),
      () => {},
      undefined,
      { scroll, pages },
    );
    let url = "";
    cleanup = () => {
      media.close();
      if (url) URL.revokeObjectURL(url);
    };
    const preview = async () => {
      body.textContent = t("正在校验…", "Verifying…");
      const file = await verifiedFile(
        item,
        project.id,
        (q) => {
          if (q.op !== "download") throw Error("format");
          return call({ kind: intake ? "readIncoming" : "read", id: item.key, offset: q.offset }, turn);
        },
        () => live(turn),
        (n) => {
          body.textContent = t("校验", "Checking") + " · " + Math.floor((n * 100) / item.size) + "%";
        },
      );
      if (!live(turn)) return;
      url = URL.createObjectURL(file);
      const download = el("a", "mat-save", t("保存文件", "Save file"));
      download.href = url;
      download.download = item.name;
      download.rel = "noopener noreferrer";
      if (intake) toggle.disabled = false;
      foot.insertBefore(download, toggle);
      if (!intake && navigator.canShare?.({ files: [file] }))
        foot.insertBefore(
          action(t("分享", "Share"), "", async () => {
            try {
              await navigator.share({ files: [file] });
            } catch (e) {
              if (live(turn) && (!(e instanceof Error) || e.name !== "AbortError"))
                speak(t("请先保存到「文件」。", "Save to Files first."), true);
            }
          }),
          toggle,
        );
      body.replaceChildren();
      try {
        const ok = await media.open(file, url);
        if (!live(turn)) return;
        if (ok === false && !body.textContent && !body.childElementCount) throw Error("format");
      } catch {
        if (live(turn))
          body.textContent = t("无法内嵌预览，可保存原件查看。", "Save the original to view this file.");
      }
    };
    void preview().catch((e) => {
      if (live(turn)) {
        body.replaceChildren();
        if (intake)
          foot.replaceChildren(action(t("刷新收件夹", "Refresh intake"), "refreshIcon", () => incoming()));
        speak(errorMessage(e), true);
      }
    });
  }
  function removeItems(items: Material[]) {
    const turn = layout("remove");
    const list = el("div", "mat-form sheet-scroll");
    list.append(
      el("h3", "", t("从材料库移除？", "Remove from project?")),
      caption(
        t(
          "将删除所选版本和对应备注。原件和已发送的副本不变。",
          "Deletes the selected versions and their source notes. Originals and previously sent copies stay intact.",
        ),
      ),
    );
    for (const x of items) list.append(identity(x));
    content.append(list);
    foot.append(
      action(t("取消", "Cancel"), "", () => browse()),
      action(
        t("确认移除", "Remove") + " · " + items.length,
        "",
        async () => {
          if (busy) return;
          loading(true);
          try {
            await call(
              {
                kind: "remove",
                tx: crypto.randomUUID(),
                revision: data.revision,
                ids: items.map((x) => x.id),
              },
              turn,
            );
            if (live(turn)) await refresh(t("已移除", "Removed"));
          } catch (e) {
            if (live(turn)) speak(errorMessage(e), true);
          } finally {
            if (!disposed) loading(false);
          }
        },
        "mat-danger",
      ),
    );
  }
  function destination(items: Material[]) {
    const turn = layout("target");
    const target = el("div", "mat-form sheet-scroll");
    target.append(
      el("h3", "", t("加入会话草稿", "Add to a draft")),
      caption(project.name + " · " + summary(items)),
    );
    const selectedNames = el("div", "mat-names");
    for (const x of items) selectedNames.append(identity(x));
    target.append(selectedNames);
    const chosen = items.map((x) => ({
      id: x.id,
      name: x.name,
      version: x.version,
      size: x.size,
      epoch,
      revision: data.revision,
      project: project.id,
      badge: badge(x),
      source: provenance(x),
    }));
    function finish(id: string) {
      if (!live(turn)) return;
      if (o.hasFiles(id)) throw Error("fileDraft");
      o.stage(id, chosen);
      o.finish();
      if (o.rooms().some((r) => r.id === id)) o.choose(id);
      toast(t("已加入草稿，尚未发送。", "Added to draft. Nothing sent."));
    }
    const explain = caption(
      t(
        "只加入选定版本。核对后在输入框点发送。",
        "Only the selected versions will be attached. Review the draft before sending.",
      ),
    );
    target.append(explain);
    content.append(target);
    const load = async () => {
      const projects: ProjectCard[] = (await o.send({ op: "projects", epoch })).projects;
      if (!live(turn)) return;
      const now = projects.find((x) => x.id === project.id && x.available);
      if (!now) throw Error("projectChanged");
      const candidates = o
        .rooms()
        .filter((r) => r.access === "control" && !r.lab && r.info?.macKey && now.keys.includes(r.info.macKey))
        .sort((a, b) => Number(b.id === o.current()?.id) - Number(a.id === o.current()?.id));
      for (const r of candidates) {
        const b = action(
          r.alias,
          "pc",
          () => {
            if (
              !o
                .rooms()
                .find((x) => x.id === r.id && x.access === "control" && x.info?.macKey === r.info?.macKey)
            )
              return speak(errorMessage(Error("stale")), true);
            try {
              finish(r.id);
            } catch (e) {
              speak(errorMessage(e), true);
            }
          },
          "mat-target",
        );
        b.disabled = o.hasFiles(r.id);
        b.dataset.room = r.id;
        b.append(
          el(
            "small",
            "",
            b.disabled
              ? t("有附件", "Has files")
              : r.id === o.current()?.id
                ? t("当前", "Current")
                : r.working
                  ? t("运行中", "Running")
                  : t("在线", "Online"),
          ),
        );
        target.append(b);
      }
      const launch = action(
        t("新建会话并加入草稿", "New session with draft"),
        "plus",
        async () => {
          if (!live(turn) || busy) return;
          loading(true);
          speak(t("正在打开项目…", "Opening project…"));
          try {
            const id = await o.launch(project, "", epoch);
            if (live(turn)) finish(id);
          } catch (e) {
            if (live(turn)) speak(errorMessage(e), true);
          } finally {
            if (!disposed) loading(false);
          }
        },
        "mat-target",
      );
      launch.id = "materialStart";
      target.append(launch);
    };
    void load().catch((e) => {
      if (live(turn)) speak(errorMessage(e), true);
    });
  }
  void refresh("", o.fromIntake);
  return { back, destroy, guard };
}
