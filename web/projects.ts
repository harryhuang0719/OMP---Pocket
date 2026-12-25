import { quantity, msg, isEnglish } from "./locale.ts";
import type { MaterialDraft } from "../src/material-types.ts";
import { materialPanel } from "./materials.ts";
import { validProjectName } from "../src/commands.ts";
import { $, el, glyph, toast } from "./render.ts";
import { hubVersion } from "../src/project-hub.ts";
import type { HubPanel } from "./hub.ts";
import type { ProjectCard } from "../src/projects.ts";
import type { MacRecord } from "../src/commands.ts";
import type { Catalog, Room } from "./ui.ts";
import type { Auxiliary } from "./center.ts";

export function projects(o: {
  demo: boolean;
  catalog: () => Catalog;
  rooms: () => Room[];
  available: () => boolean;
  prepare: () => void;
  send: (m: Auxiliary) => Promise<any>;
  pick: (v: MacRecord) => void;
  hub: (id?: string) => void;
  leaveHub: () => void;
  refreshHub: () => void;
  choose: (room: string) => void;
  current: () => Room | undefined;
  hasFiles: (id: string) => boolean;
  stage: (id: string, items: MaterialDraft[]) => void;
  launch: (project: ProjectCard, title: string, epoch: number) => Promise<string>;
}) {
  const dialog = $<HTMLDialogElement>("projectDialog"),
    list = $("projectList"),
    details = $("projectDetails"),
    error = $("projectError"),
    name = $<HTMLInputElement>("projectTitle"),
    submit = $<HTMLButtonElement>("projectLaunch"),
    add = $<HTMLButtonElement>("projectAdd"),
    reload = $<HTMLButtonElement>("projectReload"),
    place = $("projectPlace"),
    projectName = $<HTMLInputElement>("projectName"),
    back = $("projectBack"),
    heading = $("projectHeading");
  let rev = 0,
    epoch = 0,
    selected: ProjectCard | undefined,
    busy = false,
    composing = false;
  let known: ProjectCard[] = [];
  let entry: HubPanel | undefined;
  const directory = $("hubDirectory");
  const hasHub = () => o.demo || (o.catalog().version ?? 0) >= hubVersion;
  const pane = $("materialsPane"),
    library = $<HTMLButtonElement>("projectMaterials");
  const canCollect = () => o.demo || (o.catalog().version ?? 0) >= 22;
  let fromIntake = false;
  let direct = false,
    shelf: ReturnType<typeof materialPanel> | undefined;
  function clearShelf() {
    shelf?.destroy();
    shelf = undefined;
    pane.replaceChildren();
    pane.hidden = true;
    dialog.classList.remove("shelf-open");
    back.setAttribute("aria-label", msg("返回项目列表"));
  }
  function collect(p: ProjectCard) {
    if (!canCollect() || !allowed() || busy || !p.available) return;
    clearShelf();
    selected = p;
    directory.hidden = true;
    error.textContent = "";
    details.hidden = list.hidden = place.hidden = add.hidden = reload.hidden = $("projectFoot").hidden = true;
    pane.hidden = back.hidden = false;
    dialog.classList.add("shelf-open");
    heading.textContent = p.name;
    back.setAttribute("aria-label", isEnglish() ? "Back" : "返回");
    const t = ++rev;
    shelf = materialPanel({
      ...o,
      project: p,
      epoch,
      pane,
      fromIntake,
      canPreviewIntake: o.demo || (o.catalog().version ?? 0) >= 23,
      valid: () => t === rev && dialog.open && allowed() && canCollect(),
      finish: () => {
        o.leaveHub();
        close();
      },
    });
  }
  function canCreate() {
    return o.demo || (o.catalog().version ?? 0) >= 12;
  }
  function allowed() {
    return o.available() && (o.demo || o.catalog().client?.epoch === epoch);
  }
  function reset() {
    rev++;
    directory.hidden = true;
    entry = undefined;
    clearShelf();
    selected = undefined;
    busy = false;
    composing = false;
    known = [];
    name.value = projectName.value = "";
    projectName.disabled = name.disabled = submit.disabled = false;
    add.hidden = place.hidden = true;
    reload.hidden = false;
    reload.disabled = true;
    submit.textContent = msg("新建会话");
    error.textContent = "";
    $("projectPath").textContent = "";
    list.replaceChildren();
    $("projectSummary").replaceChildren();
    $("projectRecent").replaceChildren();
    details.hidden = back.hidden = $("projectFoot").hidden = true;
    list.hidden = false;
    heading.textContent = msg("项目目录");
  }
  function close() {
    dialog.close();
    reset();
  }
  function sync() {
    const can = o.available();
    $("hubInfo").hidden = !can || !hasHub();
    for (const id of ["projectHome", "projectSide", "projectInfo"]) $(id).hidden = !can;
    if (dialog.open && (!allowed() || (shelf && !canCollect()))) close();
  }
  function row(t: string, desc: string, icon: string, action: () => void) {
    const entry = el("button", "preview-entry");
    entry.type = "button";
    const label = el("span", "");
    label.append(el("strong", "", t), el("small", "", desc));
    entry.append(glyph(icon), label, glyph("right"));
    entry.onclick = () => {
      if (allowed() && !busy) action();
    };
    return entry;
  }
  function detail(p: ProjectCard, created = false) {
    directory.hidden = true;
    clearShelf();
    library.hidden = !canCollect();
    library.className = "preview-entry";
    const summaryLabel = el("span", "");
    summaryLabel.append(
      el("strong", "", isEnglish() ? "Project materials" : "项目材料"),
      el("small", "", isEnglish() ? "Files, excerpts and iCloud" : "文件、摘录与 iCloud 收件"),
    );
    library.replaceChildren(glyph("documents"), summaryLabel, glyph("right"));
    library.onclick = () => collect(p);
    selected = p;
    add.hidden = place.hidden = reload.hidden = true;
    error.textContent = "";
    submit.textContent = msg("新建会话");
    heading.textContent = p.name;
    $("projectHint").textContent = o.demo
      ? msg("示例项目，不连接 Mac。")
      : created
        ? msg("空项目已创建。启动后沿用 Mac 的 OMP 权限。")
        : msg("使用项目的原生 OMP 配置和工具权限");
    list.hidden = true;
    name.value = "";
    name.placeholder = p.name;
    details.hidden = back.hidden = $("projectFoot").hidden = false;
    submit.disabled = false;
    const summary = $("projectSummary");
    summary.replaceChildren();
    for (const [k, v] of [
      [msg("模型"), p.model || msg("沿用 OMP")],
      [msg("推理"), p.thinking || msg("沿用 OMP")],
      [msg("技能"), p.skills.join(" · ") || msg("本机配置")],
      [msg("成果"), "Pocket-Out/"],
    ]) {
      summary.append(el("dt", "", k), el("dd", "", v));
    }
    const recent = $("projectRecent");
    recent.replaceChildren();
    for (const key of p.keys) {
      const r = o.rooms().find((s) => s.info?.macKey === key);
      const record = o.catalog().desktop?.find((x) => x.key === key);
      if (r)
        recent.append(
          row(r.alias, r.working ? msg("运行中") : msg("已在线，直接接入"), "pc", () => {
            close();
            o.leaveHub();
            o.choose(r.id);
          }),
        );
      else if (record)
        recent.append(
          row(
            record.alias,
            record.state === "saved" ? msg("历史 · 先预览") : msg("查看 Mac 状态"),
            "clock",
            () => {
              close();
              o.leaveHub();
              o.pick(record);
            },
          ),
        );
      if (recent.childElementCount >= 6) break;
    }
    if (recent.childElementCount) recent.prepend(el("h3", "", msg("最近会话")));
    details.scrollTop = 0;
    back.focus({ preventScroll: true });
  }
  async function open(pickId?: string, materials = false, suggest = true, intake = false, source?: HubPanel) {
    if (materials && !canCollect())
      return toast(isEnglish() ? "Update Pocket on your host." : "请先更新电脑端 Pocket。");
    if (!o.available()) return toast(msg("需要连接可控制的 Mac，并启用原生新建。"));
    if (!dialog.open) {
      o.prepare();
      dialog.showModal();
    }
    reset();
    entry = source;
    direct = materials;
    fromIntake = intake;
    if (intake) heading.textContent = isEnglish() ? "iCloud · Choose project" : "iCloud · 选择项目";
    else if (materials)
      heading.textContent = isEnglish() ? "Materials · Choose project" : "材料库 · 选择项目";
    epoch = o.catalog().client?.epoch ?? 0;
    const t = rev;
    error.textContent = msg("读取项目…");
    try {
      const data: ProjectCard[] = (await o.send({ op: "projects", epoch })).projects;
      if (!dialog.open || t !== rev || !allowed()) return;
      known = data;
      if (materials && !pickId && suggest) {
        const key = o.current()?.info?.macKey;
        const connected = key && data.filter((p) => p.available && p.keys.includes(key));
        if (connected && connected.length === 1) return collect(connected[0]);
      }
      if (pickId) {
        const p = data.find((x) => x.id === pickId && x.available);
        if (p) {
          if (materials) collect(p);
          else detail(p);
          return;
        }
        if (source) {
          error.textContent = msg("目录已移动或被移除。请回 Mac 核对项目目录。");
          back.hidden = false;
          return;
        }
      }
      reload.disabled = false;
      add.hidden = !canCreate();
      if (source === "create" && canCreate()) {
        add.click();
        return;
      }
      directory.hidden = !!source || direct || !hasHub() || !data.length;
      error.textContent = "";
      if (!data.length) {
        list.append(
          el("h3", "", msg("还没有项目")),
          el(
            "p",
            "",
            canCreate()
              ? msg(
                  "点上方「添加项目」创建空目录。已有文件夹可在 Mac 菜单栏选择「添加项目…」，或在 Mac 的 Pocket 目录执行以下命令。",
                )
              : msg("在 Mac 菜单栏打开「项目目录…」，或在 Pocket 目录运行以下命令。"),
          ),
          el("code", "", "./omp-pocket project add ~/Projects/App"),
        );
      }
      for (const p of data) {
        const label = p.available
          ? [
              p.model || msg("OMP 默认配置"),
              p.keys.length ? quantity(p.keys.length, " 条会话") : msg("新项目"),
            ].join(" · ")
          : msg("目录已变化，请在 Mac 重新登记");
        const b = row(p.name, label, "folder", () => (direct ? collect(p) : detail(p)));
        b.disabled = !p.available;
        list.append(b);
      }
      if (data.length)
        list.append(
          el(
            "p",
            "project-caption",
            o.demo
              ? msg("离线演示，刷新后恢复样例。")
              : canCreate()
                ? msg("已有目录请从 Mac 菜单栏「添加项目…」登记，再点右上角刷新。")
                : msg("要在手机新建项目，请先更新 Mac 端。"),
          ),
        );
      list.scrollTop = 0;
    } catch {
      if (t === rev) {
        reload.disabled = false;
        error.textContent = msg("读取失败。请核对连接，点刷新重试。");
      }
    }
  }
  function updateNew() {
    if (place.hidden || busy) return;
    const raw = projectName.value.trim().normalize("NFC");
    const duplicate = known.some((p) => p.name.normalize("NFC").toLowerCase() === raw.toLowerCase());
    const valid = validProjectName(raw);
    error.textContent =
      !composing && raw && !valid
        ? msg("请使用 1–34 个中英文、数字、空格、短横线或括号，不能输入路径。")
        : !composing && duplicate
          ? msg("已有同名项目，请换一个名称。")
          : "";
    projectName.setAttribute("aria-invalid", String(!!error.textContent));
    $("projectPath").textContent = o.demo
      ? msg("离线演示，不会写入 Mac")
      : "~/Workspaces/OMP-Pocket/Projects/" + (valid ? raw : msg("项目名称"));
    submit.disabled = composing || !valid || duplicate;
  }
  add.onclick = () => {
    if (busy || !allowed() || !canCreate()) return;
    directory.hidden = true;
    list.hidden = reload.hidden = add.hidden = true;
    place.hidden = back.hidden = $("projectFoot").hidden = false;
    heading.textContent = msg("新建空项目");
    $("projectMeaning").textContent = o.demo
      ? msg("示例项目只在本页保留。")
      : msg("已有文件夹请在 Mac 菜单栏选择「添加项目…」。");
    $("projectHint").textContent = o.demo ? msg("仅供试用。") : msg("创建后再选择是否启动 OMP。");
    submit.textContent = msg("创建项目");
    projectName.value = "";
    projectName.disabled = false;
    updateNew();
    projectName.focus({ preventScroll: true });
  };
  reload.onclick = () => void open(undefined, direct, false, fromIntake);
  projectName.oninput = updateNew;
  projectName.addEventListener("compositionstart", () => {
    composing = true;
    updateNew();
  });
  projectName.addEventListener("compositionend", () => {
    composing = false;
    updateNew();
  });
  projectName.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing && !composing) {
      e.preventDefault();
      projectName.blur();
    }
  };
  async function createProject() {
    if (!canCreate() || composing || busy || !allowed() || place.hidden) return;
    updateNew();
    if (submit.disabled) return;
    const label = projectName.value.trim().normalize("NFC"),
      t = rev;
    busy = submit.disabled = projectName.disabled = true;
    error.textContent = o.demo ? msg("正在创建示例项目…") : msg("正在 Mac 创建空目录…");
    try {
      const { id } = await o.send({ op: "projectCreate", name: label, epoch, tx: crypto.randomUUID() });
      if (t !== rev || !allowed() || !dialog.open) return;
      const { projects } = await o.send({ op: "projects", epoch });
      if (t !== rev || !allowed() || !dialog.open) return;
      const created = (projects as ProjectCard[]).find((p) => p.id === id && p.available && p.name === label);
      if (!created) throw Error("uncertain");
      known = projects;
      if (entry === "create") {
        close();
        o.hub(created.id);
        return;
      }
      if (direct) {
        busy = false;
        collect(created);
      } else detail(created, true);
    } catch (e) {
      if (t !== rev) return;
      const code = e instanceof Error ? e.message : "";
      error.textContent =
        code === "projectExists"
          ? msg("同名项目或文件夹已存在，请换名或返回项目列表。")
          : code === "projectName"
            ? msg("请检查项目名称。")
            : code === "projectPath"
              ? msg("工作目录不可用，请在 Mac 上检查文件夹和权限。")
              : code === "limit"
                ? msg("项目已满。可在 Mac 移除不再使用的入口。")
                : msg("尚未确认创建结果。请返回列表刷新核对，避免重复创建。");
    } finally {
      if (t === rev) {
        projectName.disabled = busy = false;
        if (!place.hidden) submit.disabled = true;
      }
    }
  }
  submit.onclick = async () => {
    if (!place.hidden) return createProject();
    if (busy || !selected || !allowed()) return;
    const t = rev,
      title = name.value.trim();
    if (title && !/^[\p{L}\p{N} _·().-]{1,34}$/u.test(title)) {
      error.textContent = msg("名称可包含中英文、数字、空格和短横线。");
      return;
    }
    busy = submit.disabled = name.disabled = true;
    error.textContent = msg("正在 Mac 项目中启动…");
    try {
      await o.launch(selected, title, epoch);
      if (t === rev) {
        o.leaveHub();
        close();
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      if (t === rev)
        error.textContent =
          code === "projectChanged"
            ? msg("目录已移动或被移除。请回 Mac 核对项目目录。")
            : code === "max"
              ? msg("窗口已满。请在 Mac 列表中关闭空闲的 Pocket 后台。")
              : code === "name"
                ? msg("请使用简短的会话名称。")
                : msg("未确认启动。请先查看 Mac 列表，避免重复新建。");
    } finally {
      name.disabled = false;
      if (t === rev) {
        busy = submit.disabled = false;
      }
    }
  };
  function goBack() {
    if (busy) return;
    if (shelf) {
      if (shelf.back()) return;
      if (!direct && selected) return detail(selected);
    }
    if (entry) {
      close();
      return;
    }
    void open(undefined, direct, false, fromIntake);
  }
  back.onclick = goBack;
  $("projectClose").onclick = () => {
    if (!shelf?.guard()) close();
  };
  dialog.oncancel = (e) => {
    if (shelf) {
      e.preventDefault();
      goBack();
    }
  };
  dialog.onclose = () => {
    if (!dialog.open) {
      reset();
      o.refreshHub();
    }
  };
  dialog.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === "Escape" && (selected || !place.hidden) && !busy && !e.isComposing) {
      e.preventDefault();
      goBack();
    }
  };
  $("projectSide").onclick = () => void open();
  $("projectInfo").onclick = () => {
    $<HTMLDialogElement>("info").close();
    void open();
  };
  directory.onclick = () => {
    close();
    o.hub();
  };
  return {
    open,
    sync,
    close,
    fromHub: (mode: HubPanel, id?: string) => open(id, mode === "materials", false, false, mode),
  };
}
