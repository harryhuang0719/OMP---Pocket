// Layout and visual viewports can resize independently while the keyboard is up.
// The safe-area values may still describe portrait for several frames after a turn.
export type Frame = {
  w: number;
  h: number;
  screenW: number;
  screenH: number;
  layoutH: number;
  native: boolean;
  keyboard: boolean;
  top: number;
  right: number;
  bottom: number;
  left: number;
};
export function displayArea(s: Frame) {
  let { top, right, bottom, left } = s;
  const { w, h, native, keyboard } = s;
  const fullWidth = Math.abs(s.screenW - w) < 5;
  const total = Math.max(s.layoutH, h);
  const landscape = w > total || (s.screenW > s.screenH && w >= s.screenW - 110);
  // A conventional notched iPhone reserves both sides in landscape and
  // still needs its bottom home indicator. Duo puts status on just one side.
  const oneSide = Math.max(left, right) >= 44 && Math.min(left, right) <= 8;
  const hasRibbon = native && landscape && w >= 780 && oneSide;
  // Some hosts give us the already-inset application rectangle. Do not pay twice.
  const outsideSide =
    native &&
    oneSide &&
    s.screenW >= 780 &&
    s.screenW > s.screenH &&
    w >= 740 &&
    s.screenW - w >= 46 &&
    s.screenW - w <= 110;
  if (outsideSide && Math.abs(s.screenW - w - right - left) < 6) left = right = 0;
  if (native && !keyboard && s.screenH - h > 18 && Math.abs(s.screenH - h - top - bottom) < 5)
    top = bottom = 0;
  if (keyboard) bottom = 0;
  if (hasRibbon || outsideSide) {
    // In side-status landscape only the side is occupied. Ignore stale portrait caps.
    if (top >= 45 && top <= 105) top = 0;
    if (bottom <= 42) bottom = 0;
  }
  // On a tall inner display the clock and status glyphs occupy just the upper
  // trailing corner. The title can occupy the leading part of that same band.
  const corner =
    native &&
    w >= 620 &&
    w <= 765 &&
    !landscape &&
    top >= 56 &&
    top <= 106 &&
    (fullWidth || s.screenW < w - 100);
  const band = corner ? top : 0;
  if (corner) top = 0;
  const sideStatus = hasRibbon || outsideSide;
  return { top, right, bottom, left, band, sideStatus, corner };
}

// A compact Duo cover exposes its screen-wide layout and a single broad
// right inset. Never spend a ribbon that the OS already excluded from the page.
export function coverControls(
  w: number,
  screenW: number,
  screenH: number,
  left: number,
  right: number,
  h: number,
) {
  const cover =
    w >= 400 &&
    w <= 735 &&
    (w <= 540 || screenH <= 520) &&
    Math.abs(w - screenW) < 6 &&
    left <= 8 &&
    right >= 70 &&
    right <= 110 &&
    w - left - right >= 310;
  if (!cover) return 0;
  // Reserve the complete upper status cluster, plus room for glass endcaps.
  return Math.max(0, Math.min(9, Math.floor((h - 178 - 20) / 46)));
}
export function screenGeometry(w: number, h: number) {
  // iOS can return natural orientation during a rotation. Prefer the screen
  // dimension nearest the actual width, and never consume more than the web view.
  const x = screen.width,
    y = screen.height;
  const swap = Math.abs(w - y) + 5 < Math.abs(w - x) && Math.abs(w - y) < 6;
  const width = swap ? y : x,
    height = swap ? x : y;
  return { width: width || w, height: height || h };
}

export type WindowMetrics = {
  native: boolean;
  touch: boolean;
  editing: boolean;
  w: number;
  layout: number;
  cssH: number;
  view: number;
  top: number;
  screenW: number;
  screenH: number;
  best: number;
  panel: boolean;
};
// iOS can leave portrait's large top displacement in visualViewport.offsetTop
// after Find → keyboard → rotate. The bottom edge is still reported correctly.
// Do not translate the whole web app and thereby pay for the top band twice.
export function visibleWindow(m: WindowMetrics) {
  const { native, w, layout, cssH, screenW, screenH, best, editing, touch } = m;
  const view = Math.round(m.view),
    off = Math.max(0, Math.round(m.top));
  const app = native && w >= 580;
  const fits = Math.abs(screenW - w) <= 5;
  const normal = Math.max(layout, cssH, best, app && fits ? screenH : 0);
  const shifted = app && off >= 32 && off <= 126;
  const bottom = view + (shifted ? off : 0);
  const square =
    app &&
    m.panel &&
    fits &&
    screenH > w + 135 &&
    (Math.abs(bottom - w) <= 5 ||
      Math.abs(view - w) <= 5 ||
      (Math.abs(layout - w) <= 5 && Math.abs(bottom - layout) < 6));
  const flipped = app && m.panel && fits && w > screenH + 135 && layout > screenH + 130 && bottom >= screenH;
  if (square || flipped) {
    return { h: screenH, y: 0, keyboard: false, source: "rotation" };
  }
  const viewBottom = Math.min(normal, bottom);
  const keyboard = native
    ? (editing && (normal - viewBottom > Math.max(115, normal * 0.205) || viewBottom < 300)) ||
      (!editing && layout - viewBottom > Math.max(170, layout * 0.32) && !fits)
    : layout - view > 90 || (editing && touch && (best - view > 90 || view < 305));
  if (native && !keyboard) {
    // A standalone window owns its layout viewport. A stale reduced visual
    // viewport or a retained form focus is not a new physical screen size.
    let h = Math.max(layout, cssH);
    if (fits && screenH > 0) h = Math.min(h, screenH);
    if (shifted && fits && Math.abs(bottom - screenH) <= 5) h = screenH;
    return { h, y: 0, keyboard: false, source: "layout" };
  }
  const y = shifted ? 0 : off;
  return {
    h: Math.max(1, Math.min(native ? normal : layout, viewBottom)),
    y,
    keyboard,
    source: shifted ? "keyboard-edge" : "visual",
  };
}

// screen.width / height can describe the cover display even while the application
// is on the inner one. Derive the other axis from the last observed orientation.
export type Axes = { short: number; long: number; cap: number };
export function matchReturn(
  w: number,
  h: number,
  portrait: Axes | undefined,
  side: number,
  large = 0,
  prior = 0,
) {
  if (w < 760 || side < 44 || h < 460 || w <= h) return 0;
  // Real Duo reading: 100vh=669 while innerHeight, 100dvh and visualViewport
  // all say 587, offset=0. Cover-display screen dimensions are unrelated.
  for (const reference of [large, prior]) {
    const cap = reference - h;
    if (reference < w - 100 && cap >= 40 && cap <= 112 && Math.abs(side - cap) <= 24) return reference;
  }
  if (
    portrait &&
    Math.abs(w - portrait.long) <= 6 &&
    portrait.cap >= 40 &&
    portrait.cap < 120 &&
    Math.abs(portrait.short - h - portrait.cap) <= 4
  )
    return portrait.short;
  return 0;
}

// In portrait the status area can be omitted from both the dynamic viewport
// and the reported top inset. Prefer a measured height for the same axis.
// Never infer a full panel from an open software keyboard.
export function portraitExtent(
  w: number,
  layout: number,
  large: number,
  prior: number,
  top: number,
  bottom: number,
  side: number,
  coverReported = false,
) {
  if (w < 620 || w > 765 || layout < w + 130 || side > 44) return;
  // A cold start can report the outer panel and only the cropped inner view.
  // Limit this fallback to the observed standalone geometry. It triggers a
  // remeasure and hit test, never an unverified negative translation.
  const cold = coverReported && w === 669 && layout === 869 && !top && bottom === 34 && !side;
  const target = Math.max(large, prior, cold ? 951 : 0);
  const diff = target - layout;
  if (target < w + 150 || target > w * 1.72 || diff < 20 || diff > 132) return;
  // Some containers exclude the bottom home area, some the top, some both.
  const foot = bottom >= 20 && bottom <= 45 ? bottom : 0;
  if (foot && Math.abs(diff - foot) <= 3) return { height: target, head: 0, foot: diff };
  if (diff >= 52 && diff <= 106 && (!top || Math.abs(diff - top) <= 6))
    return { height: target, head: diff, foot: 0 };
  const head = diff - foot;
  if (foot && head >= 52 && head <= 106 && (!top || Math.abs(head - top) <= 6))
    return { height: target, head, foot };
}

// On Duo a landscape-to-portrait turn can leave a 255px visual viewport even
// though the keyboard still ends at the same edge as before the turn. Track
// keyboard occlusion only during this edit, never across reloads or devices.
export class KeyboardEdges {
  private portrait?: { width: number; hidden: number };
  private landscape?: { width: number; short: number; hidden: number; side: number };
  reset() {
    this.portrait = this.landscape = undefined;
  }
  fit(w: number, full: number, h: number, side: number, portrait: boolean) {
    const hidden = full - h;
    if (!portrait) {
      if (w >= 780 && side >= 46 && full >= 490 && full < w - 90 && hidden >= 135 && h > full * 0.32)
        this.landscape = { width: w, short: full, hidden, side };
      return;
    }
    if (w < 620 || w > 765 || full < w + 130 || side > 44) return;
    if (h >= full * 0.4 && h <= full * 0.76) {
      this.portrait = { width: w, hidden };
      this.landscape = undefined;
      return;
    }
    const before = this.landscape;
    if (
      !before ||
      Math.abs(before.short - w) > 5 ||
      Math.abs(before.width - full) > 130 ||
      h >= full * 0.36 ||
      h < 120
    )
      return;
    const known = this.portrait?.width === w;
    // A first turn may start in landscape with no previous portrait sample.
    // Leave extra clearance when estimating from the last wide keyboard.
    const covered = known ? this.portrait!.hidden : before.hidden + before.side + 16;
    const edge = Math.floor(full - covered);
    if (edge < h + 96 || edge < full * 0.4 || edge > full * 0.76) return;
    return { edge, known };
  }
}

// An on-screen keyboard can occupy a different fraction of the same display
// in each orientation. Reserve a full row for editing whenever a narrow pane
// can still show a useful transcript above both rows.
export function compactKeys(width: number, height: number, installed: boolean) {
  if (width < 496) return height < (installed ? 268 : 328);
  return height < (installed ? 530 : 370);
}

// Freely sized iPad web apps report the window and the full display separately.
// The small rounded window insets still include traffic lights at top left.
export function floatingWindow(
  w: number,
  screenWidth: number,
  screenHeight: number,
  top: number,
  bottom: number,
  side: number,
) {
  return (
    Math.min(screenWidth, screenHeight) >= 720 &&
    side < 10 &&
    top > 0 &&
    top <= 44 &&
    (top < 18 ||
      (bottom > 0 && bottom <= 16) ||
      (Math.abs(screenWidth - w) > 5 && Math.abs(screenHeight - w) > 5))
  );
}

// A folded display can keep reporting only the 68pt accessory bar after a
// turn, or just 32–49pt for the whole document on the return. On a full
// cover the real keyboard is larger. A previous software keyboard or a
// direct tap into an editor distinguishes it from keyboard-only navigation.
export class CoverKeyboard {
  private last?: { width: number; height: number; hidden: number };
  private interrupted = false;
  private hardware = false;
  physicalKey() {
    this.last = undefined;
    this.interrupted = false;
    this.hardware = true;
  }
  measure(input: {
    width: number;
    height: number;
    screenWidth: number;
    screenHeight: number;
    left: number;
    right: number;
    view: number;
    editing: boolean;
    installed: boolean;
    touched?: boolean;
  }) {
    const { width, height, screenWidth, screenHeight, left, right, view, editing, installed } = input;
    const side = Math.max(left, right);
    const short = Math.min(width, screenHeight),
      long = Math.max(width, screenHeight);
    const compact =
      installed &&
      Math.abs(screenWidth - width) <= 5 &&
      short >= 400 &&
      short <= 500 &&
      long >= 600 &&
      long <= 735 &&
      side >= 70 &&
      side <= 110 &&
      Math.min(left, right) <= 8;
    if (!compact || !editing) {
      this.last = undefined;
      this.interrupted = false;
      this.hardware = false;
      return;
    }
    if (Math.abs(height - screenHeight) > 5) return;
    const hidden = screenHeight - view,
      prev = this.last,
      wide = width > screenHeight;
    const swapped = !!prev && Math.abs(prev.width - screenHeight) < 6 && Math.abs(prev.height - width) < 6;
    const carried = swapped && Math.abs(hidden - prev.hidden) < 6;
    // The first landscape reading can still include the last portrait
    // keyboard's height (93–133pt of usable space on the folded display).
    const collapsed =
      view > 0 &&
      (view < Math.min(84, screenHeight * 0.21) || (this.interrupted && wide && view < screenHeight * 0.3));
    const accessory = Math.abs(hidden - 68) <= 3;
    const typed = hidden >= 140 && view >= screenHeight * 0.26 && view <= screenHeight * 0.8;
    if (typed && !carried && !collapsed) {
      this.hardware = false;
      this.last = { width, height: screenHeight, hidden };
      return;
    }
    if (
      !collapsed &&
      !carried &&
      !(accessory && !this.hardware && (this.interrupted || !!prev || input.touched))
    )
      return;
    this.interrupted = true;
    // Reserve the taller Pinyin candidate row too. Normal heights and a
    // floating keyboard remain authoritative as soon as WebKit restores them.
    const edge = Math.floor(screenHeight * (wide ? 0.355 : 0.45));
    return { edge, known: false };
  }
}

// The iPhone keyboard animation can stop reporting its keys after a turn.
// In that case the visual viewport excludes just the 68px accessory row.
// Remember only sizes, only in this page, and only from a software keyboard.
export class PhoneKeyboard {
  private samples = new Map<number, { full: number; edge: number }>();
  private last?: { width: number; full: number; hidden: number; safe: number };
  endEdit() {
    this.last = undefined;
  }
  measure(width: number, full: number, view: number, safe: number) {
    const delta = full - view;
    if (delta > 135 && view >= 70 && view <= full * 0.77) {
      this.samples.set(width, { full, edge: view });
      this.last = { width, full, hidden: delta, safe };
      return;
    }
    // Never treat an external keyboard's shortcut bar alone as a docked
    // keyboard. A preceding software keyboard on the swapped axes is required.
    const prev = this.last;
    if (
      !prev ||
      Math.abs(delta - 68) > 3 ||
      Math.abs(prev.width - full) > 5 ||
      Math.abs(prev.full - width) > 5
    )
      return;
    const sample = this.samples.get(width);
    if (sample && Math.abs(sample.full - full) < 4) return { edge: sample.edge, known: true };
    // Estimate from the other orientation only until iOS provides the edge.
    const cover = width > full ? Math.max(232, prev.hidden - prev.safe) : prev.hidden + safe + 56;
    return { edge: Math.max(64, Math.floor(full - cover)), known: false };
  }
}

// iPadOS may issue a second, scaled-down keyboard reading shortly after an
// otherwise accurate turn. Use the first reading only on an actual axis swap,
// for the same full-screen edit. A window resize never qualifies.
export class TabletKeyboard {
  private sample?: { width: number; height: number; edge: number; until: number; held?: number };
  reset() {
    this.sample = undefined;
  }
  turningTo(width: number, height: number) {
    const prev = this.sample;
    return !!prev && prev.width === height && prev.height === width && prev.edge > 0;
  }
  measure(width: number, height: number, view: number, now: number) {
    const prev = this.sample;
    if (!prev || width !== prev.width || height !== prev.height) {
      const rotated = this.turningTo(width, height);
      this.sample = { width, height, edge: 0, until: rotated ? now + 1300 : 0 };
    }
    const m = this.sample!;
    if (m.held !== undefined && Math.abs(view - m.held) <= 2) return { edge: m.edge, known: true };
    m.held = undefined;
    if (
      m.edge &&
      now < m.until &&
      view < m.edge * 0.61 &&
      view > m.edge * 0.34 &&
      view < height * 0.38 &&
      m.edge - view >= 120
    ) {
      m.held = view;
      return { edge: m.edge, known: true };
    }
    if (view >= height * 0.4 && view <= height * 0.8 && height - view >= 160) m.edge = view;
    if (view === height) m.edge = 0;
  }
}

// A display change while typing can leave WebKit's visual viewport at
// zero (installed), negative (Safari), or smaller by the cover width
// after returning. Trust real readings again as soon as they agree.
// All measurements are local to the current, uninterrupted editing gesture.
export class HingeKeyboard {
  private last?: "cover" | "inner";
  private docked = false;
  private switched = false;
  private clearances = new Map<number, number>();
  private previous?: { w: number; view: number };

  reset() {
    this.last = undefined;
    this.docked = false;
    this.switched = false;
    this.clearances.clear();
    this.previous = undefined;
  }

  measure(w: number, full: number, view: number, browserHeight?: number) {
    const display =
      ((w === 382 || w === 466) && full >= 510 && full <= 678) ||
      ((w === 594 || w === 678) && full >= 320 && full <= 466)
        ? "cover"
        : (w === 951 && full >= 475 && full <= 669) || (w === 669 && full >= 735 && full <= 951)
          ? "inner"
          : undefined;
    if (!display || !Number.isFinite(view)) return;
    if (this.last && this.last !== display) this.switched = this.docked;
    this.last = display;
    const hidden = full - view;
    const known = this.clearances.get(w);
    if (this.switched) {
      // On a quick unfold + quarter turn the keyboard's 68 px accessory
      // sometimes replaces the entire occlusion. Require real keys from the
      // other panel during this edit, never infer a keyboard on first focus.
      // This occurs both in a single Safari tab (561 - 493) and the
      // installed application (951 - 883). Browser chrome is already
      // accounted for in the dynamic viewport height.
      const barOnly = Math.abs(hidden - 68) <= 3;
      // On the first unfold with Safari's tab strip, the 513px viewport
      // can report 493–494px as visible even with the keyboard docked.
      // Its top offset changes again as the page reflows. Match the stable
      // large/dynamic viewport pair instead, within this same edit only.
      const toolbarInset =
        w === 951 &&
        browserHeight !== undefined &&
        this.clearances.has(382) &&
        Math.abs(browserHeight - full - 83) <= 3 &&
        ((Math.abs(full - 513) <= 3 && Math.abs(hidden - 19) <= 3) || (Math.abs(full - 537) <= 3 && barOnly));
      // During a cover-to-inner transition Safari with a tab strip can
      // return a positive but impossible keyboard edge (381 or 434 in
      // a 537px layout). Only repair this observed browser geometry, after
      // a docked cover sample in the same edit, until real keys report.
      const partialKeyboard =
        w === 951 && Math.abs(full - 537) <= 3 && this.clearances.has(382) && hidden >= 96 && hidden <= 220;
      // In a Home Screen app, unfolding during a full keyboard edit can
      // produce a zero landscape viewport, then only 175–176px when turned
      // upright. The real keyboard still begins below 500px. Only correct
      // this implausible reading after measuring keys on the cover during
      // this same edit. Never inherit the estimate on a cold focus.
      const shortPortrait =
        w === 669 && full === 951 && this.clearances.has(466) && view > 0 && view < full * 0.28;
      if (
        ((view <= 0 && view >= -195) || barOnly || partialKeyboard || toolbarInset || shortPortrait) &&
        display === "inner"
      ) {
        // Prefer this width's measured occlusion. In a single Safari tab,
        // its docked keyboard takes about 26 px more than on the cover.
        // Carry any extra candidate-row height with a small safety margin.
        const cover = this.clearances.get(382);
        const estimate =
          w < full ? 426 : barOnly && !toolbarInset && cover !== undefined ? Math.max(300, cover + 31) : 350;
        // Safari has already collapsed its tab bar in the 19px-offset
        // frame. Subtract the docked keys from the large viewport once.
        // Once WebKit reports a real clearance it belongs to the dynamic one.
        const span = toolbarInset && !barOnly && known === undefined ? browserHeight : full;
        return Math.max(124, span - (known ?? estimate));
      }
      // Changing fields on the inner panel intentionally discards the
      // old cover sample. If both inner orientations measured real keys
      // and a fold returns the stale 212px edge, use the conservative
      // cover allowance until an actual cover reading arrives.
      if (
        w === 466 &&
        full === 678 &&
        known === undefined &&
        this.clearances.has(669) &&
        this.clearances.has(951) &&
        (Math.abs(view - 212) <= 3 || Math.abs(view - 472) <= 3 || barOnly)
      )
        return Math.floor(full * 0.45);
      if (
        display === "cover" &&
        w < full &&
        (barOnly ||
          (hidden >= 420 && hidden <= 484) ||
          (w === 466 && full === 678 && Math.abs(view - 472) <= 3)) &&
        known !== undefined
      ) {
        return full - known;
      }
    }
    // Width may change one frame before visualViewport.height. Never
    // learn the previous display's edge as a measurement of the new one.
    if (this.previous && this.previous.w !== w && this.previous.view === view) return;
    // A transient 472px viewport on the 678px cover excludes only 206px.
    // It must not replace the keyboard measurement from before the fold.
    const minimum = display === "inner" || (w === 466 && full === 678) ? 280 : 180;
    const maximum = w === 669 && full === 951 ? 435 : 414;
    if (view > 120 && hidden >= minimum && hidden <= maximum && view > full * 0.28) {
      this.previous = { w, view };
      this.docked = true;
      this.clearances.set(w, hidden);
    }
  }
}
