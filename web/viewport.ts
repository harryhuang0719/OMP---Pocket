import { msg } from "./locale.ts";
import { rightTools } from "./rail.ts";
import {
  displayArea,
  compactKeys,
  coverControls,
  floatingWindow,
  KeyboardEdges,
  CoverKeyboard,
  HingeKeyboard,
  PhoneKeyboard,
  TabletKeyboard,
  screenGeometry,
  visibleWindow,
  portraitExtent,
  matchReturn,
  type Axes,
} from "./frame.ts";
// Geometry is driven by the visible viewport, not a device name. Segment data is an enhancement.
import { $ } from "./render.ts";
type Rect = Pick<DOMRectReadOnly, "width" | "height" | "top" | "left" | "right" | "bottom">;
export function segmentLayout(rects: readonly Rect[], w: number, h: number) {
  if (
    rects.length !== 2 ||
    rects.some((r) => [r.width, r.height, r.left, r.right, r.top, r.bottom].some((v) => !Number.isFinite(v)))
  )
    return;
  const [a, b] = [...rects].sort((a, b) => a.left - b.left);
  if (a.right <= b.left + 1 && Math.min(a.width, b.width) >= 300 && a.left < 4 && Math.abs(b.right - w) < 6)
    return {
      mode: "book" as const,
      edge: Math.round(a.right),
      gap: Math.max(0, Math.round(b.left - a.right)),
    };
  const [t, d] = [...rects].sort((a, b) => a.top - b.top);
  if (
    t.bottom <= d.top + 1 &&
    t.top < 4 &&
    t.height >= 185 &&
    h - d.top >= 178 &&
    Math.abs(t.left - d.left) < 5
  )
    return {
      mode: "laptop" as const,
      edge: Math.round(t.bottom),
      gap: Math.max(0, Math.round(d.top - t.bottom)),
    };
}
export type Anchor = { id: string; portion: number; offset: number; fallback: number };
// Only the reading pane is ordered. Skip complete rows and folded tool
// groups by their bottom edge, then inspect the first visible group.
function firstRow(parent: Element, top: number): HTMLElement | undefined {
  const children = parent.children;
  let low = 0,
    high = children.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const bounds = children[middle].getBoundingClientRect();
    if (!bounds.height) break;
    if (bounds.bottom <= top + 1) low = middle + 1;
    else high = middle;
  }
  for (let i = low; i < children.length; i++) {
    const child = children[i] as HTMLElement;
    const rect = child.getBoundingClientRect();
    if (!rect.height || rect.bottom <= top + 1) continue;
    if (child.classList.contains("line") && child.dataset.row) return child;
    if (child.classList.contains("batch")) {
      const group = child.querySelector(".runBody:not([hidden])");
      const found = group && firstRow(group, top);
      if (found) return found;
    }
  }
}
export function readAnchor(feed: HTMLElement): Anchor | undefined {
  const top = feed.getBoundingClientRect().top;
  const root = feed.querySelector("#entries");
  let node = root && firstRow(root, top);
  if (!node) {
    // A long local command can take up the whole viewport below the transcript.
    const candidates = root
      ? feed.querySelectorAll<HTMLElement>(
          "#clientOut .line[data-row], #stream .line[data-row], #pending .line[data-row]",
        )
      : feed.querySelectorAll<HTMLElement>(".line[data-row]");
    for (const candidate of candidates) {
      const rect = candidate.getBoundingClientRect();
      if (rect.height && rect.bottom > top + 1 && candidate.dataset.row) {
        node = candidate;
        break;
      }
    }
  }
  if (!node?.dataset.row) return;
  const r = node.getBoundingClientRect();
  const offset = r.top - top;
  return {
    id: node.dataset.row,
    portion: offset < 0 ? -offset / r.height : 0,
    offset: Math.max(0, offset),
    fallback: feed.scrollTop,
  };
}
export function restoreAnchor(feed: HTMLElement, a: Anchor) {
  const n = feed.querySelector<HTMLElement>('.line[data-row="' + CSS.escape(a.id) + '"]');
  if (!n) {
    feed.scrollTop = a.fallback;
    return;
  }
  const rect = n.getBoundingClientRect();
  const target =
    feed.scrollTop + rect.top - feed.getBoundingClientRect().top - a.offset + rect.height * a.portion;
  feed.scrollTop = target;
  // A taller pane can temporarily reach the end before the desired row reaches its top.
  return target > feed.scrollTop + 1;
}
export function viewport(opts: {
  pinned: () => boolean;
  alignFirst: () => boolean;
  pin: () => void;
  reflow: () => void;
  closeDrawer: () => void;
}) {
  const shell = $("shell"),
    feed = $("feed"),
    body = document.body,
    ref = $("reference");
  const vv = window.visualViewport;
  const standalone = matchMedia("(display-mode: standalone)");
  const fullApp = matchMedia("(display-mode: fullscreen)");
  const installed = () =>
    standalone.matches ||
    fullApp.matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  let focusMode =
    installed() && (navigator.maxTouchPoints > 0 || document.documentElement.clientWidth < 1200);
  let manualFocus = false;
  let glass = "clear";
  const reduce = matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more)");
  const focusOption = $("focusLayout");
  const material = $("material");
  try {
    const previous = localStorage.getItem("pocket-focus-layout");
    if (previous === "on" || previous === "off") {
      focusMode = previous === "on";
      manualFocus = true;
    }
    const choice = localStorage.getItem("pocket-material");
    if (choice === "soft" || choice === "solid") glass = choice;
  } catch {}
  function materialState() {
    const effective = reduce.matches ? "solid" : glass;
    body.dataset.material = effective;
    for (const button of material.querySelectorAll("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.material === effective));
      button.disabled = reduce.matches;
    }
    $("glassLabel").textContent = reduce.matches ? msg("跟随系统") : msg("玻璃");
  }
  for (const button of material.querySelectorAll("button")) {
    button.onclick = () => {
      glass = button.dataset.material!;
      try {
        localStorage.setItem("pocket-material", glass);
      } catch {}
      materialState();
    };
  }
  reduce.addEventListener("change", materialState);
  materialState();
  let innerRail = false;
  const insetControl = $("innerRail");
  try {
    innerRail = localStorage.getItem("pocket-inset-rail") === "1";
  } catch {}
  insetControl.onclick = () => {
    innerRail = !innerRail;
    try {
      localStorage.setItem("pocket-inset-rail", innerRail ? "1" : "0");
    } catch {}
    measure();
  };
  const rail = $("actionRail"),
    tools = $("toolsNav"),
    header = $("sessionHeader"),
    probe = $("safeProbe");
  const railSettings = rightTools(() => measure());
  let dockBucket = "",
    dockChosen = false,
    canToggle = false,
    largeKeyboard = false;
  const setSideControls = (active: boolean, compact: boolean, cover = false) => {
    const target = active ? rail : header;
    if (tools.parentElement !== target) target.append(tools);
    const status = $("statusBar"),
      slot = active && !cover ? header : $("input").closest("footer")!.querySelector(".bottom")!;
    if (status.parentElement !== slot) slot.append(status);
    rail.hidden = !active;
    shell.classList.toggle("has-tools", active);
    rail.classList.toggle("compact", compact);
  };
  let saved: Anchor | undefined,
    pending = 0,
    settle = 0;
  let hadWidth = 0,
    hadHeight = 0;
  let dockHidden = false,
    wantRef = false,
    fullPreview = false,
    inTransition = false;
  const maxima = new Map<number, number>();
  const touch = matchMedia("(any-pointer: coarse)");
  const foldedKeys = new CoverKeyboard();
  const hinge = new HingeKeyboard();
  let resumedTab = false;
  let tappedField: Element | null = null;
  document.addEventListener(
    "pointerdown",
    (e) => {
      const target = e.target;
      tappedField =
        e.isTrusted &&
        e.pointerType === "touch" &&
        target instanceof Element &&
        target.matches("input:not([readonly]),textarea:not([readonly])")
          ? target
          : null;
    },
    { capture: true, passive: true },
  );
  document.addEventListener("focusout", (e) => {
    if (e.target === tappedField) tappedField = null;
    hinge.reset();
  });
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.isTrusted &&
        !event.isComposing &&
        (event.metaKey ||
          event.ctrlKey ||
          event.key === "Tab" ||
          event.key === "Escape" ||
          event.key.startsWith("Arrow"))
      ) {
        tappedField = null;
        foldedKeys.physicalKey();
        hinge.reset();
        schedule();
      }
    },
    true,
  );
  let keyboardPreference: "auto" | "bar" | "inline" = "auto";
  function keyboardLayout(shown: boolean, compact: boolean) {
    const inline =
      shown &&
      (body.classList.contains("single-line") ||
        keyboardPreference === "inline" ||
        (keyboardPreference === "auto" && compact));
    body.classList.toggle("type-mode", shown);
    body.classList.toggle("inline-keys", inline);
    $("miniKeys").setAttribute("aria-expanded", String(!inline));
    $("miniKeys").setAttribute("aria-label", inline ? msg("展开快捷栏") : msg("精简快捷栏"));
  }
  const navi = navigator as Navigator & { devicePosture?: EventTarget };
  const win = window as Window & { viewport?: { segments?: Rect[] } };
  const remembered = () => {
    if (!inTransition && !opts.pinned()) saved = readAnchor(feed);
  };
  const hasRail = () => shell.classList.contains("docked");
  const split = () => shell.classList.contains("dual");
  let revision = 0,
    signature = "",
    turnEnd = 0;
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const legacy = $("largeProbe");
  let portrait: Axes | undefined;
  let reservedTop = 0;
  const keyEdges = new KeyboardEdges();
  const handset = new PhoneKeyboard();
  const tablet = new TabletKeyboard();
  const phoneInsets = new Map<number, { top: number; left: number; right: number; bottom: number }>();
  let seenSide: { width: number; right: number; left: number } | undefined;
  let lastField: Element | null = null;
  let panCheck = 0;
  function resetPagePan() {
    if (!installed() || document.hidden || Math.abs((vv?.scale ?? 1) - 1) > 0.035) return;
    if (window.scrollY || document.documentElement.scrollTop)
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }
  // Never persisted or sent. Keep the last few changes visible from /viewport
  // even after summoning the software keyboard changes the active frame.
  const lastFrames: string[] = [];
  let resetTimer = 0,
    recheck = 0,
    resetting = false,
    attempted = false,
    miss = false;
  let returnKey = "",
    canPaint = false;
  const fitOption = $("fitEdge");
  const preview = $("fitPreview");
  let stretch = false,
    trial = false,
    rollbackTimer = 0;
  // Only landscape supports a verified alignment override. A short portrait
  // host physically clips content outside its top edge, including pointer hits.
  const preference = "pocket-landscape-top-verified";
  try {
    stretch = localStorage.getItem(preference) === "yes";
  } catch {}
  function clearPreview() {
    clearTimeout(rollbackTimer);
    trial = false;
    preview.hidden = true;
  }
  function finishTrial(save = false) {
    clearPreview();
    stretch = save;
    try {
      if (save) localStorage.setItem(preference, "yes");
      else localStorage.removeItem(preference);
    } catch {}
    measure();
  }
  fitOption.onclick = () => {
    if (fitOption.hidden) return;
    $<HTMLDialogElement>("info").close();
    if (stretch) {
      finishTrial(false);
      return;
    }
    if (!miss || canPaint) return;
    trial = true;
    preview.hidden = false;
    rollbackTimer = window.setTimeout(() => finishTrial(false), 12000);
    measure();
  };
  $("fitQuick").onclick = () => fitOption.click();
  $("cancelFit").onclick = () => finishTrial(false);
  // Keep a manual top alignment only if the exposed header was actually tapped.
  // An inaccessible header can never leave a permanent, clipped toolbar behind.
  header.addEventListener(
    "click",
    (e) => {
      if (
        !trial ||
        !e.isTrusted ||
        !e.detail ||
        !header.querySelector("#sessionMeta")?.contains(e.target as Node)
      )
        return;
      e.stopImmediatePropagation();
      e.preventDefault();
      finishTrial(true);
    },
    true,
  );
  document.addEventListener("visibilitychange", () => {
    if (trial && document.hidden) finishTrial(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && trial) finishTrial(false);
  });
  const meta = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  // iOS sometimes advertises the large height before the painted window grows.
  // Test the actual hit plane instead of equating 100vh with available pixels.
  function bottomReachable(extent: number) {
    const root = document.documentElement;
    const hit = document.elementFromPoint(Math.floor(root.clientWidth / 2), extent - 4);
    return hit !== null && (hit === root || root.contains(hit));
  }
  function requestCover() {
    if (
      !miss ||
      !installed() ||
      document.hidden ||
      !meta ||
      resetting ||
      attempted ||
      Math.abs((vv?.scale ?? 1) - 1) > 0.03
    )
      return;
    attempted = true;
    resetting = true;
    const original = meta.content;
    const doc = document.documentElement;
    // Invalidate WebKit's actual initial containing block, not an isolated probe.
    // Keep active text fields and composition mounted. Both writes are pre-paint.
    if (
      !doc.querySelector("input:focus,textarea:focus,dialog[open]") &&
      !body.classList.contains("keyboard")
    ) {
      const display = doc.style.display;
      doc.style.display = "none";
      void doc.offsetHeight;
      doc.style.display = display;
      void doc.offsetHeight;
    }
    meta.content = original.replace(/viewport-fit(?:-\w+)?=cover/g, (v) => v.replace("=cover", "=contain"));
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      meta.content = original;
      resetting = false;
      if ((doc.scrollTop || window.scrollY) && !doc.querySelector("input:focus,textarea:focus,dialog[open]"))
        window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      measure();
      clearTimeout(recheck);
      recheck = window.setTimeout(schedule, 550);
    };
    // Keep the intermediate fit through a layout pass so rotation cannot
    // coalesce the two metadata writes. Bound the attempt to one per return.
    requestAnimationFrame(() => requestAnimationFrame(finish));
    window.setTimeout(finish, 100);
  }
  const physical = new Map<number, number>();
  const composer = $("input"),
    query = $("query"),
    filter = $("roomFilter");
  let stableFrame: { w: number; layout: number; view: number; top: number } | undefined;
  const notices = $("notices");
  let noticed = 0;
  function measure(force = true, paneChange = false) {
    if (resetting) return;
    const current = {
      w: Math.round(document.documentElement.clientWidth),
      layout: innerHeight,
      view: Math.floor(vv?.height ?? innerHeight),
      top: Math.max(0, Math.round(vv?.offsetTop ?? 0)),
    };
    // Handle only the observed change between two integrated displays.
    // In particular leave a pinch, split window or first invalid frame alone.
    const field = document.activeElement;
    const panel =
      window.devicePixelRatio === 3 &&
      navigator.maxTouchPoints > 0 &&
      ((Math.min(screen.width, screen.height) === 466 && Math.max(screen.width, screen.height) === 678) ||
        (Math.min(screen.width, screen.height) === 669 && Math.max(screen.width, screen.height) === 951));
    const editing = field?.matches('textarea,input:not([type=file]),select,[contenteditable="true"]');
    // A background Safari tab can inherit the *other* app's last inner-screen
    // keyboard edge (374 px on a 580 px cover tab), even with no text focus.
    // In that case restore only the layout this tab already measured at rest.
    if (
      resumedTab &&
      panel &&
      !installed() &&
      !document.hidden &&
      !editing &&
      current.w === 382 &&
      current.top === 0 &&
      window.scrollY === 0 &&
      current.view >= 300 &&
      current.view <= 382 &&
      current.layout - current.view > 140 &&
      (maxima.get(current.w) ?? 0) >= current.layout - 1 &&
      Math.abs(current.layout - document.documentElement.clientHeight) <= 1 &&
      !win.viewport?.segments?.[1] &&
      Math.abs((vv?.scale ?? 1) - 1) <= 0.035 &&
      Math.abs(parseFloat(getComputedStyle(probe).height) - current.layout) <= 1
    ) {
      current.view = current.layout;
    }
    const largeH = Math.round(legacy.getBoundingClientRect().height);
    if (
      panel &&
      field?.matches("textarea,input:not([type=file])") &&
      !win.viewport?.segments?.[1] &&
      Math.abs((vv?.scale ?? 1) - 1) <= 0.035
    ) {
      if (field !== lastField) hinge.reset();
      const span = Math.round(parseFloat(getComputedStyle(probe).height));
      const edge = hinge.measure(current.w, span, current.view, installed() ? undefined : largeH);
      if (edge !== undefined) {
        current.view = edge;
        current.layout = span;
        if (installed()) current.top = 0;
      }
    }
    // During iOS auto-zoom and display switches a visual viewport may be
    // scaled or report a negative sentinel. Do not resize to those metrics.
    // Explicit panel changes still have to paint, using the last stable box.
    const transient =
      Math.abs((vv?.scale ?? 1) - 1) > 0.035 ||
      !(current.w > 0 && current.view > 0 && current.layout > 0) ||
      !Number.isFinite(current.w + current.view + current.layout + current.top);
    if (transient && !paneChange) return;
    if (!transient) stableFrame = current;
    if (!stableFrame) return;
    const { w, layout, view, top } = stableFrame;
    // After folding in Safari, its address field can float over the
    // original keyboard boundary. A subsequent keystroke clips painting
    // strictly to the short visual viewport. Keep the layout height for
    // continuity, but put interactive controls inside the actual clip.
    const visualEdge = Math.floor(vv?.height ?? view);
    const browserClip =
      panel &&
      !installed() &&
      w === 382 &&
      visualEdge >= 124 &&
      visualEdge <= 158 &&
      view > visualEdge + 24 &&
      editing
        ? visualEdge
        : 0;
    const native = installed(),
      focus = document.activeElement;
    const edit = focus === composer,
      search = focus === query,
      filtering = !edit && !search && !!focus?.matches("textarea,input:not([type=file])");
    const touchUI = touch.matches || navigator.maxTouchPoints > 0 || native;
    const keyFocus = edit || search || filtering;
    if (!native || !keyFocus || lastField !== focus) {
      keyEdges.reset();
      handset.endEdit();
      tablet.reset();
    }
    lastField = keyFocus ? focus : null;
    if (native && keyFocus && window.scrollY !== 0 && !document.hidden) {
      // Only the transcript scrolls. iOS may pan the root while revealing the
      // textarea, especially if the keyboard remains open during a turn.
      resetPagePan();
      clearTimeout(panCheck);
      panCheck = window.setTimeout(resetPagePan, 180);
    }
    const reported = screenGeometry(w, view);
    const size = { ...reported };
    const cs = getComputedStyle(probe),
      px = (x: string) => parseFloat(x) || 0;
    const cssH = Math.round(px(cs.height));
    const raw = {
      top: px(cs.paddingTop),
      right: px(cs.paddingRight),
      bottom: px(cs.paddingBottom),
      left: px(cs.paddingLeft),
    };
    // On the very first launch of a Home Screen icon, WebKit can leave
    // *all* insets at zero until a keyboard cycle. Only this verified
    // physical cover (1398 x 2034) has a status column in that state.
    // A real inset, a browser tab, windowing or segments always win.
    const coldCover =
      native &&
      (navigator as Navigator & { standalone?: boolean }).standalone === true &&
      navigator.maxTouchPoints >= 5 &&
      window.devicePixelRatio === 3 &&
      !win.viewport?.segments?.[1] &&
      w === 466 &&
      reported.width === 466 &&
      reported.height === 678 &&
      Math.abs(Math.max(layout, largeH) - reported.height) < 4 &&
      !raw.top &&
      !raw.left &&
      !raw.right &&
      raw.bottom <= 34;
    if (coldCover) {
      raw.right = 84;
      raw.bottom = 34;
    }
    const phone =
      native &&
      !win.viewport?.segments?.[1] &&
      Math.abs(reported.width - w) <= 5 &&
      Math.min(reported.width, reported.height) <= 480 &&
      Math.max(reported.width, reported.height) >= 520 &&
      Math.max(raw.left, raw.right) < 78;
    if (phone) {
      const wide = w > reported.height;
      const stale = wide ? raw.top > 0 && !raw.left && !raw.right : raw.left > 0 && raw.right > 0;
      if (stale) {
        const saved = phoneInsets.get(w);
        if (saved) Object.assign(raw, saved);
        else if (wide) {
          raw.left = raw.right = raw.top >= 40 ? raw.top : 0;
          raw.top = 0;
        }
      } else if (raw.top || raw.left || raw.right || raw.bottom) phoneInsets.set(w, { ...raw });
    }
    // A standalone display can switch axes before WebKit replaces the top
    // safe area with the side ribbon. Do not slide the terminal down for a frame.
    if (
      native &&
      w >= 780 &&
      w > layout &&
      raw.top >= 52 &&
      raw.top <= 106 &&
      !raw.left &&
      !raw.right &&
      (portrait?.long === w || seenSide?.width === w)
    ) {
      raw.left = seenSide?.width === w ? seenSide.left : 0;
      raw.right = seenSide?.width === w ? seenSide.right : raw.top;
      raw.top = 0;
    }
    const sideInset = Math.max(raw.left, raw.right);
    const floating =
      native && floatingWindow(w, reported.width, reported.height, raw.top, raw.bottom, sideInset);
    const oneSide = sideInset >= 44 && Math.min(raw.left, raw.right) <= 8;
    if (native && w >= 780 && oneSide && w > layout)
      seenSide = { width: w, right: raw.right, left: raw.left };
    if (native && w >= 580 && w < 780 && raw.top >= 48 && sideInset < 42) {
      const long = Math.max(layout, largeH, cssH, physical.get(w) ?? 0);
      if (long > w + 140) {
        portrait = { short: w, long, cap: raw.top };
        physical.set(long, w);
        physical.set(w, long);
      }
    }
    if (native && w >= 780 && oneSide && layout >= 540) {
      const known = physical.get(w) ?? 0;
      // Store the widest usable height, never a shortened or keyboard frame.
      if (layout > known && layout < w - 135) {
        physical.set(w, layout);
        physical.set(layout, w);
      }
    }
    // A freely resized iPad window may happen to be as wide as a previously
    // measured panel. A width match alone does not identify the same screen.
    const canUsePanel =
      native && (oneSide || reported.width < w - 100 || (Math.abs(reported.width - w) <= 6 && raw.top >= 48));
    if (canUsePanel && physical.has(w) && (Math.abs(size.width - w) > 6 || Math.abs(size.height - w) < 6)) {
      size.width = w;
      size.height = physical.get(w)!;
    }
    const observed = canUsePanel ? (physical.get(w) ?? 0) : 0;
    const tall =
      native &&
      !floating &&
      (win.viewport?.segments?.length ?? 0) < 2 &&
      w >= 620 &&
      w <= 765 &&
      Math.max(largeH, observed, layout) > w + 130;
    const portraitFit = tall
      ? portraitExtent(
          w,
          layout,
          Math.max(largeH, cssH),
          Math.max(observed, canUsePanel && Math.abs(reported.width - w) <= 5 ? reported.height : 0),
          raw.top,
          raw.bottom,
          sideInset,
          reported.width < w - 100 && reported.height < layout,
        )
      : undefined;
    const extent =
      native && view >= layout - 3 && top < 4
        ? (portraitFit?.height ??
          (oneSide ? matchReturn(w, layout, portrait, sideInset, largeH, observed) : 0))
        : 0;
    const returned = extent > 0;
    // A keyboard resize can make the discrepancy disappear temporarily. Only a
    // new window width starts another attempt, never a focus or keyboard cycle.
    if (w !== hadWidth) {
      reservedTop = 0;
      attempted = false;
      retriedKey = "";
    }
    if (returned) {
      if (portraitFit?.head) portrait = { short: w, long: extent, cap: portraitFit.head };
      physical.set(w, extent);
      physical.set(extent, w);
      size.width = w;
      size.height = extent;
    }
    const nextKey = returned ? [w, extent, layout].join("/") : "";
    if (returnKey !== nextKey) {
      returnKey = nextKey;
      clearTimeout(resetTimer);
      clearTimeout(recheck);
      resetTimer = 0;
      recheck = 0;
      canPaint = false;
    }
    // A portrait status area is external to the page on some Home Screen
    // installs. Check where taps land without moving the document or changing
    // viewport metadata. A later resize can make the full panel available.
    miss = returned && !tall;
    if (miss) {
      const root = document.documentElement;
      const extentPx = extent + "px";
      if (root.style.getPropertyValue("--app-extent") !== extentPx)
        root.style.setProperty("--app-extent", extentPx);
      if (!body.classList.contains("recover-extent")) body.classList.add("recover-extent");
    } else {
      body.classList.remove("recover-extent");
      if (document.documentElement.style.getPropertyValue("--app-extent"))
        document.documentElement.style.removeProperty("--app-extent");
    }
    canPaint = returned && bottomReachable(extent);
    if (miss && !canPaint && !attempted && !resetTimer)
      resetTimer = window.setTimeout(() => {
        resetTimer = 0;
        requestCover();
      }, 260);
    const extra = returned ? extent - layout : 0;
    if (trial && (!miss || canPaint || keyFocus || shell.hidden)) clearPreview();
    const raise = miss && !canPaint && !shell.hidden && (stretch || trial);
    const guard = returned && !canPaint && !raise ? extra : 0;
    if (tall && returned) reservedTop = canPaint ? 0 : (portraitFit?.head ?? 0);
    else if (!tall || (layout > w + 130 && !portraitFit)) reservedTop = 0;
    body.classList.toggle("fit-up", raise);
    body.classList.toggle("window-limited", guard > 0);
    body.classList.toggle("hold-window", miss && !canPaint && (attempted || raise));
    fitOption.hidden = !miss || canPaint;
    fitOption.setAttribute("aria-checked", String(stretch));
    const optionLabel = stretch ? msg("横屏贴顶") : msg("试用横屏贴顶");
    if (fitOption.firstElementChild?.textContent !== optionLabel)
      fitOption.querySelector("span")!.textContent = optionLabel;
    body.style.setProperty("--fit-gap", miss ? extra + "px" : "0px");
    body.style.setProperty("--fit-guard", miss ? guard + "px" : "0px");
    const windowSized =
      !canUsePanel &&
      reported.width >= 720 &&
      raw.top < 48 &&
      !sideInset &&
      layout === view &&
      Math.abs(largeH - layout) <= 1;
    if (windowSized && native) size.height = layout;
    const best = windowSized ? layout : (maxima.get(w) ?? 0);
    const winBox = visibleWindow({
      native,
      touch: touchUI,
      editing: keyFocus,
      w,
      layout,
      cssH: returned ? layout : cssH,
      view,
      top,
      screenW: size.width,
      screenH: size.height,
      best,
      panel: canUsePanel,
    });
    const foldedEdge = foldedKeys.measure({
      width: w,
      height: Math.max(largeH, cssH, layout),
      screenWidth: reported.width,
      screenHeight: reported.height,
      left: raw.left,
      right: raw.right,
      view,
      editing: keyFocus,
      touched: focus === tappedField,
      installed: native && !floating && !win.viewport?.segments?.[1],
    });
    const phoneEdge =
      phone && keyFocus ? handset.measure(w, reported.height, view, raw.top + raw.bottom) : undefined;
    const tabletFrame =
      native &&
      !floating &&
      !canUsePanel &&
      !win.viewport?.segments?.[1] &&
      Math.min(w, layout) >= 720 &&
      Math.abs(w - layout) > 5 &&
      Math.abs(reported.width - w) <= 3;
    const fullTablet = tabletFrame && Math.abs(reported.height - layout) <= 3;
    // Layout can turn before the screen dimensions do. Keep the prior sample
    // through a square layout or a lagging square display on an exact axis swap.
    // Never infer an edge from that transient frame or carry it into a split window.
    const waitingForScreen = tabletFrame && Math.abs(reported.height - w) <= 3 && tablet.turningTo(w, layout);
    if (!fullTablet && !waitingForScreen && (floating || Math.abs(w - layout) > 5)) tablet.reset();
    const padEdge = fullTablet && keyFocus ? tablet.measure(w, layout, view, performance.now()) : undefined;
    const keyboard = winBox.keyboard || !!phoneEdge || !!padEdge || !!foldedEdge;
    const statusOutside = tall && !canPaint && !!(portraitFit?.head || (keyboard && reservedTop));
    const outside = statusOutside ? portraitFit?.head || reservedTop : 0;
    const full = Math.max(largeH, observed, layout, cssH) - outside;
    const adjusted =
      native && keyFocus && keyboard && !win.viewport?.segments?.[1]
        ? keyEdges.fit(w, full, winBox.h, sideInset, tall)
        : undefined;
    const restored =
      adjusted && layout >= adjusted.edge && bottomReachable(adjusted.edge) ? adjusted : undefined;
    const repair = foldedEdge ?? phoneEdge ?? (padEdge && bottomReachable(padEdge.edge) ? padEdge : restored);
    const inset = repair ? 0 : winBox.y;
    const h = returned ? extent - guard : (repair?.edge ?? winBox.h);
    body.classList.toggle("portrait-limited", statusOutside);
    if (!keyboard && !keyFocus) maxima.set(w, Math.max(h, best));
    const segments = segmentLayout(win.viewport?.segments ?? [], w, h);
    const nextSignature = [
      wantRef,
      fullPreview,
      w,
      h,
      inset,
      browserClip,
      keyboard,
      keyboard && edit,
      keyboard && search,
      keyboard && filtering,
      size.width,
      size.height,
      tall,
      layout,
      view,
      top,
      cssH,
      reported.width,
      reported.height,
      statusOutside,
      floating,
      repair?.known,
      raw.top,
      raw.left,
      raw.bottom,
      raw.right,
      coldCover,
      returned,
      attempted,
      canPaint,
      raise,
      guard,
      largeH,
      native,
      touchUI,
      dark.matches,
      focusMode,
      segments?.mode,
      segments?.edge,
      segments?.gap,
      shell.dataset.single,
      shell.hidden,
    ].join("|");
    if (!force && signature === nextSignature && notices.offsetHeight === noticed) return;
    signature = nextSignature;
    const token = ++revision;
    const wasPinned = opts.pinned(),
      prev = wasPinned ? undefined : (saved ?? readAnchor(feed));
    const turning = hadWidth && Math.abs(hadWidth - w) > 70;
    if (turning || body.classList.contains("rotating")) {
      body.classList.add("rotating");
      clearTimeout(turnEnd);
      turnEnd = window.setTimeout(() => body.classList.remove("rotating"), 160);
    }
    body.classList.toggle("installed", native);
    body.classList.toggle("floating", floating);
    body.classList.toggle("focus", focusMode);
    focusOption.setAttribute("aria-checked", String(focusMode));
    body.classList.toggle("keyboard", keyboard);
    body.classList.toggle("find-keyboard", keyboard && search);
    body.style.setProperty("--vh", h + "px");
    body.style.setProperty("--dy", inset + "px");
    const effectiveInsets = { ...raw };
    if (tall && portraitFit) {
      if (portraitFit.head) effectiveInsets.top = canPaint ? portraitFit.head : 0;
      if (portraitFit.foot && !canPaint) effectiveInsets.bottom = 0;
    } else if (statusOutside) {
      effectiveInsets.top = 0;
    } else if (tall && !raw.top && portrait?.short === w && layout === portrait.long) {
      // The height can recover one update before the status inset does.
      effectiveInsets.top = portrait.cap;
    }
    const frame = displayArea({
      ...effectiveInsets,
      w,
      h,
      screenW: size.width,
      screenH: size.height,
      layoutH: Math.max(innerHeight, native && Math.abs(size.width - w) < 5 ? size.height : 0),
      native: native && !segments,
      keyboard,
    });
    if (browserClip && keyboard) frame.bottom = Math.max(frame.bottom, h - browserClip);
    const { left, right, top: padT, bottom: padB, band } = frame;
    for (const n of [shell, $("gate")]) {
      for (const [side, val] of Object.entries({ L: left, R: right, T: padT, B: padB }))
        n.style.setProperty("--in" + side, val + "px");
      n.style.setProperty("--corner-band", band + "px");
    }
    const usable = w - left - right,
      available = Math.max(0, h - padT - padB);
    // A notice takes its height from the panes below it. Dialogs and the buttons
    // beside the clock stay where they are. A low window has no room for one.
    shell.style.setProperty("--safe-top", padT + band + "px");
    shell.classList.toggle("no-notices", available - band < 300);
    noticed = notices.offsetHeight;
    shell.style.setProperty(band ? "--corner-band" : "--inT", padT + band + noticed + "px");
    const below = available - noticed;
    // A modal is in the top layer, outside the shell. Give it the current
    // tap-safe bounds too, especially while searching with a keyboard.
    const panelTop = padT + band + (floating && available >= 220 ? 46 : 0);
    body.style.setProperty("--sheet-top", inset + panelTop + "px");
    const sheetSpace = Math.max(1, Math.min(h, layout) - panelTop - padB);
    body.style.setProperty("--sheet-space", sheetSpace + "px");
    body.classList.toggle("compact-answer", sheetSpace < 236);
    body.style.setProperty("--sheet-l", left + "px");
    body.style.setProperty("--sheet-r", right + "px");
    $("fitQuick").hidden = !(miss && guard && attempted && !keyboard && usable >= 735 && !trial);
    const typing = edit && keyboard;
    const coverSlots =
      native && !segments && !floating
        ? coverControls(w, size.width, size.height, left, right, available)
        : 0;
    const cover = coverSlots > 0;
    const dockTools =
      cover || (touchUI && !segments && below - band >= 232 && (usable >= 770 || (native && usable >= 625)));
    shell.classList.toggle("cover-rail", cover);
    shell.classList.toggle("near-edge", cover && innerRail);
    // The same buttons keep keyboard focus and accessibility names across folds.
    railSettings.limit(cover ? coverSlots : 0);
    shell.style.setProperty(
      "--cover-cap",
      Math.max(178, Math.round((available + 178 - 12 - (coverSlots * 46 + 6)) / 2)) + "px",
    );
    shell.dataset.coverSlots = String(coverSlots);
    const edgeAvailable =
      frame.sideStatus && right >= 66 && right <= 110 && available >= 315 && w >= 840 && dockTools;
    insetControl.hidden = !edgeAvailable && !cover;
    insetControl.setAttribute("aria-checked", String(innerRail));
    const systemEdge = cover || (edgeAvailable && !innerRail),
      railSpace = systemEdge ? available : below;
    shell.classList.toggle(
      "rail-extended",
      cover || (dockTools && railSpace - band >= 440 && !keyboard && (!systemEdge || railSpace >= 552)),
    );
    shell.classList.toggle("status-side", frame.sideStatus);
    shell.classList.toggle("status-top", frame.corner);
    shell.style.setProperty(
      "--gesture-gap",
      (frame.sideStatus && h >= 620 && !keyboard ? Math.min(10, Math.round(raw.bottom / 3)) : 0) + "px",
    );
    const title = $("sessionMeta");
    if (frame.corner && typing) {
      title.removeAttribute("role");
      title.removeAttribute("aria-label");
      title.tabIndex = -1;
    } else if (!title.hasAttribute("role")) {
      title.setAttribute("role", "button");
      title.setAttribute("aria-label", msg("查看会话详情"));
      title.tabIndex = 0;
    }
    shell.classList.toggle("in-ribbon", systemEdge);
    setSideControls(dockTools, !cover && (railSpace - band < 370 || (systemEdge && railSpace < 550)), cover);
    const baseH = Math.max(
      innerHeight,
      maxima.get(w) ?? 0,
      native && Math.abs(size.width - w) < 110 ? size.height : 0,
    );
    largeKeyboard = typing && (h < baseH * 0.69 || available < 370);
    body.classList.toggle("large-kbd", largeKeyboard);
    const align = segments?.mode === "book" && usable >= 600;
    const stacked = segments?.mode === "laptop" && available > 390 && !keyboard;
    const wide = usable >= 640 || align;
    const canSplit = wide && !stacked && segments?.mode !== "laptop";
    const resize = hadWidth !== w || hadHeight !== h;
    if (resize && hadWidth !== w && $("drawer").classList.contains("open")) opts.closeDrawer();
    inTransition = true;
    // Preview stays on the same physical side across keyboard frames. On narrow
    // screens it shares the vertical space above the conversation.
    const overlay = wantRef && fullPreview;
    const side = wantRef && canSplit && !overlay && below > 190;
    const deck = wantRef && stacked && !overlay;
    const peek = wantRef && !side && !overlay && !deck && below >= 186;
    shell.classList.toggle("peek", peek);
    shell.classList.toggle("peek-compact", peek && keyboard);
    $("refDrag").setAttribute("aria-orientation", peek ? "horizontal" : "vertical");
    canToggle = wide && !align && !stacked && (!side || usable >= 984);
    const bucket =
      (focusMode ? "focus" : "classic") + "-" + (usable < 720 ? "tall" : usable < 1150 ? "wide" : "desk");
    if (bucket !== dockBucket) {
      dockBucket = bucket;
      let saved: string | null = null;
      try {
        saved = localStorage.getItem("pocket-sidebar-" + bucket);
      } catch {}
      dockChosen = saved === "open" || saved === "closed";
      dockHidden = saved === "closed";
    }
    const roomy =
      touchUI && !frame.sideStatus && !frame.corner && !segments && usable >= 980 && available >= 300;
    const quietSidebar =
      !dockChosen &&
      ((touchUI && available < 420 && !frame.sideStatus) ||
        (focusMode && (!roomy || manualFocus)) ||
        (native && (usable < 760 || shell.dataset.single === "true")));
    const dock =
      (canToggle &&
        !dockHidden &&
        !quietSidebar &&
        !((typing || (search && keyboard)) && touchUI && (usable < 1130 || available < 300))) ||
      (align && !side);
    shell.classList.toggle("docked", dock);
    shell.classList.toggle("dual", side);
    shell.classList.toggle("overlay", overlay);
    shell.classList.toggle("book", !!align);
    shell.classList.toggle("laptop", !!stacked);
    shell.classList.toggle("lower-reference", !!deck);
    shell.style.setProperty(
      "--spine",
      Math.max(0, (segments?.edge ?? 0) - (align ? left : padT + noticed)) + "px",
    );
    shell.style.setProperty("--hinge", (segments?.gap ?? 0) + "px");
    shell.style.setProperty("--usable-height", below + "px");
    const editorWidth = typing ? $("workspace").clientWidth : usable;
    const editingHeight = available - band;
    body.classList.toggle("single-line", keyboard && editingHeight < 114);
    body.classList.toggle("bar-only", keyboard && editingHeight < 78);
    keyboardLayout(typing, compactKeys(editorWidth, editingHeight, native));
    body.classList.toggle("short", below < 444);
    body.classList.toggle("shallow", below < 315);
    body.classList.toggle("tiny", below < 242);
    body.classList.toggle("micro", below < 184);
    if (dock && $("drawer").classList.contains("open")) opts.closeDrawer();
    ref.hidden = !(side || overlay || deck || peek);
    if (ref.hidden) {
      ref.setAttribute("aria-hidden", "true");
    } else ref.removeAttribute("aria-hidden");
    const drawerOpen = $("drawer").classList.contains("open");
    $("workspace").inert = overlay || drawerOpen;
    notices.inert = drawerOpen;
    rail.inert = drawerOpen || overlay;
    $("drawer").inert = overlay;
    $("reference").inert = drawerOpen;
    $("refToggle").classList.toggle("has-reference", wantRef);
    $("refToggle").setAttribute("aria-expanded", String(!ref.hidden));
    $("openDrawer").setAttribute("aria-expanded", String(hasRail() || drawerOpen));
    if (overlay && !ref.contains(document.activeElement)) $("refClose").focus({ preventScroll: true });
    if (!keyboard && available >= 315) keyboardPreference = "auto";
    const mode = stacked
      ? msg("上下折叠")
      : align
        ? msg("书本折叠")
        : side
          ? msg("分栏预览")
          : peek
            ? msg("上下预览")
            : overlay
              ? msg("全屏预览")
              : hasRail()
                ? msg("会话侧栏")
                : msg("单栏");
    if (native && !keyboard) {
      const step = w + "×" + h + (guard ? " (−" + guard + ")" : "");
      if (lastFrames.at(-1) !== step) {
        lastFrames.push(step);
        if (lastFrames.length > 4) lastFrames.shift();
      }
    }
    $("viewInfo").textContent =
      w +
      " × " +
      h +
      " · " +
      mode +
      (native ? " · Web App" : "") +
      (typing ? msg(" · 输入") : "") +
      " · 2.14.0";
    $("viewInfo").title =
      msg("屏幕 ") +
      reported.width +
      " × " +
      reported.height +
      " · " +
      (dark.matches ? msg("深色") : msg("浅色")) +
      msg("\n安全区 ") +
      [raw.top, raw.right, raw.bottom, raw.left].join("/") +
      " · " +
      (cover
        ? coldCover
          ? msg("外屏右栏（启动校准）")
          : msg("外屏右栏")
        : floating
          ? msg("浮动窗口")
          : systemEdge
            ? msg("右侧状态栏")
            : dockTools
              ? msg("侧边操作")
              : msg("顶栏")) +
      msg("\n布局 ") +
      layout +
      msg(" · 可视 ") +
      view +
      " + " +
      top +
      " · " +
      (repair ? (repair.known ? msg("键盘复位") : msg("键盘估算")) : winBox.source) +
      "\nVH " +
      largeH +
      " · DVH " +
      cssH +
      msg(" · 目标 ") +
      ((canUsePanel && physical.get(w)) || "-") +
      " · " +
      (statusOutside
        ? msg("系统顶部 ") + (portraitFit?.head || reservedTop) + "px"
        : returned
          ? canPaint
            ? msg("已铺满")
            : tall
              ? msg("系统底部 ") + extra + "px"
              : raise
                ? msg("贴顶 ") + extra + "px"
                : attempted
                  ? msg("系统保留 ") + extra + "px"
                  : msg("重测中")
          : msg("正常")) +
      (lastFrames.length > 1 ? msg("\n窗口  ") + lastFrames.join(" → ") : "");
    hadWidth = w;
    hadHeight = h;
    opts.reflow();
    // Apply the anchor during this frame, before paint. Follow-up geometry
    // events are folded together; an unchanged frame never scrolls twice.
    const clamped =
      !shell.hidden && !opts.pinned() && !opts.alignFirst() && prev && !!restoreAnchor(feed, prev);
    clearTimeout(settle);
    settle = window.setTimeout(() => {
      if (token !== revision) return;
      inTransition = false;
      if (!shell.hidden && !opts.pinned())
        $("jump").hidden =
          !feed.classList.contains("past-window") &&
          feed.scrollHeight - feed.clientHeight - feed.scrollTop < 1;
      if (clamped) saved = prev;
      else remembered();
    }, 80);
  }
  function schedule() {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      measure(false);
    });
  }
  let late = 0;
  const focusRefresh = () => {
    schedule();
    clearTimeout(late);
    late = window.setTimeout(schedule, 240);
  };
  const manualScroll = () => {
    ++revision;
    clearTimeout(settle);
    inTransition = false;
    saved = undefined;
  };
  for (const ev of ["pointerdown", "wheel", "touchstart"])
    feed.addEventListener(ev, manualScroll, { passive: true });
  document.addEventListener("focusin", focusRefresh);
  document.addEventListener("focusout", focusRefresh);
  for (const ev of ["resize", "pageshow", "scroll"]) window.addEventListener(ev, schedule);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      resumedTab = true;
      schedule();
    }
  });
  for (const ev of ["resize", "scroll"]) vv?.addEventListener(ev, schedule);
  // Insets and the keyboard frequently settle *after* the orientation event.
  for (const media of [standalone, fullApp, matchMedia("(orientation: landscape)"), dark])
    media.addEventListener("change", schedule);
  const observe = new ResizeObserver(schedule);
  observe.observe(probe, { box: "border-box" });
  observe.observe(legacy, { box: "border-box" });
  observe.observe(notices, { box: "border-box" });
  // A notice comes and goes without a resize. Make room before the next frame is drawn.
  new MutationObserver(() => measure(false)).observe(notices, {
    attributes: true,
    attributeFilter: ["hidden"],
    subtree: true,
  });
  let rotateCheck = 0;
  const settleRotation = () => {
    schedule();
    clearTimeout(rotateCheck);
    rotateCheck = window.setTimeout(schedule, 315);
  };
  screen.orientation?.addEventListener?.("change", settleRotation);
  window.addEventListener("orientationchange", settleRotation);
  navi.devicePosture?.addEventListener("change", schedule);
  for (const axis of ["horizontal", "vertical"])
    matchMedia("(" + axis + "-viewport-segments: 2)").addEventListener("change", schedule);
  feed.addEventListener("scroll", remembered, { passive: true });
  function keep() {
    saved = opts.pinned() ? undefined : readAnchor(feed);
  }
  function setRef(show: boolean, full = false) {
    keep();
    wantRef = show;
    fullPreview = show && full;
    if (show && $("drawer").classList.contains("open")) opts.closeDrawer();
    measure(true, true);
  }
  // A session switch can complete between two delayed WebKit viewport updates.
  // Recheck the actual surface after settling, without repeatedly reloading or
  // resetting the nested feed. Only the outer page is allowed to snap to zero.
  let choiceTimer = 0,
    retriedKey = "";
  const onSelection = () => {
    if (!installed()) return;
    clearTimeout(choiceTimer);
    const align = () => {
      if (
        document.hidden ||
        resetting ||
        trial ||
        Math.abs((vv?.scale ?? 1) - 1) > 0.035 ||
        body.classList.contains("keyboard") ||
        document.querySelector("input:focus,textarea:focus,dialog[open]")
      )
        return;
      if (window.scrollY || document.documentElement.scrollTop)
        window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      measure(false);
    };
    requestAnimationFrame(align);
    choiceTimer = window.setTimeout(() => {
      align();
      if (
        !miss ||
        canPaint ||
        trial ||
        stretch ||
        !attempted ||
        !returnKey ||
        retriedKey === returnKey ||
        document.hidden ||
        document.querySelector("input:focus,textarea:focus,dialog[open]")
      )
        return;
      retriedKey = returnKey;
      attempted = false;
      requestCover();
    }, 400);
  };
  function toggleFocus() {
    keep();
    focusMode = !focusMode;
    manualFocus = true;
    try {
      localStorage.setItem("pocket-focus-layout", focusMode ? "on" : "off");
    } catch {}
    if ($("drawer").classList.contains("open")) opts.closeDrawer();
    measure();
    return focusMode;
  }
  focusOption.onclick = toggleFocus;
  return {
    toggleFocus,
    onSelection,
    measure,
    schedule,
    hasRail,
    split,
    setRef,
    keep,
    changing: () => inTransition,
    largeKeyboard: () => largeKeyboard,
    saved: () => saved,
    reset: () => {
      revision++;
      saved = undefined;
      clearTimeout(settle);
      inTransition = false;
    },
    toggleKeys() {
      keyboardPreference = body.classList.contains("inline-keys") ? "bar" : "inline";
      measure();
    },
    toggleDock() {
      if (canToggle && !body.classList.contains("type-mode")) {
        keep();
        dockChosen = true;
        dockHidden = hasRail();
        try {
          localStorage.setItem("pocket-sidebar-" + dockBucket, dockHidden ? "closed" : "open");
        } catch {}
        measure();
        return true;
      }
      return false;
    },
  };
}
