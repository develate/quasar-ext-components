import { nextTick } from 'vue';
import { springEasing } from '../spring';
import type { SpringSpec } from '../spring';
import type { TabBarEngine, TabBarEngineConfig, TabBarEngineOptions, TabBarMode } from './types';

/**
 * The pixel half of TabBar.
 *
 * Vue owns the item list, the slots and every ARIA attribute. This closure owns geometry and
 * pixels. There is no per-frame JavaScript anywhere in here: a transition is integrated once as a
 * spring, baked into keyframes, and handed to WAAPI. Scroll input is threshold-based, so it does
 * work only on the frames where the minimized state actually flips.
 *
 * Why the glass capsule animates `width` instead of a transform, which would be compositable:
 *
 *  1. A capsule scaled along its main axis stops being a capsule - the end caps turn into pointed
 *     ellipses. At the ~0.35 scale a minimize needs, that is unmissable.
 *  2. The 9-slice fix (two translating caps, one scaling middle) needs three boxes, and three
 *     boxes cannot share one `backdrop-filter`: each would sample only its own slice of backdrop
 *     and clamp at the seams, drawing two visible vertical lines through the blur.
 *  3. `clip-path: inset(... round ...)` would avoid the layout, but a clipped backdrop-filter is
 *     still unreliable in WebKit, which is the primary target.
 *
 * So the capsule resizes for real. The cost is bounded on purpose: the glass and shadow elements
 * are EMPTY and absolutely positioned inside a `contain: layout` bar, so the per-frame layout is a
 * single box with nothing to reflow. What is actually expensive is re-sampling and re-blurring the
 * backdrop on every frame, and `glassDuringMotion: 'freeze'` exists to buy that back.
 *
 * Backdrop roots: `backdrop-filter` is cancelled by any ancestor that establishes a backdrop root -
 * `filter`, `opacity < 1`, `mask`, `mix-blend-mode`, `contain: paint`, or a `will-change` naming
 * any of them. That is why the bar uses `contain: layout style` and never `paint`, why the glass
 * is a SIBLING of the items rather than their parent, and why `will-change` is only ever set to
 * `transform` on the glass.
 */

/** Below this, a size change is not worth an animation. */
const EPSILON = 0.5;
/** Cheap guard against a zero-width bar during the first layout pass. */
const MIN_BAR_SIZE = 1;

interface ItemSnapshot {
  key: string;
  /** Offset from the bar's border box. Stored on both axes so a bar/rail morph FLIPs correctly. */
  dx: number;
  dy: number;
  w: number;
  h: number;
}

interface Metrics {
  vertical: boolean;
  barSize: number;
  barCross: number;
  keys: string[];
  els: HTMLElement[];
  labels: (HTMLElement | null)[];
  disabled: boolean[];
  /** Main-axis offset of each item from the bar's border box. */
  starts: number[];
  /** Main-axis size of each item. */
  sizes: number[];
  /** Main-axis centre of each item's icon, which is what a minimized capsule centres on. */
  iconCentres: number[];
}

/**
 * A complete visual state. Every animated value in the component is one of these fields, which is
 * what lets an interrupted transition be resumed by lerping two poses instead of reading the DOM.
 */
interface Pose {
  glassStart: number;
  glassSize: number;
  shift: number[];
  itemOpacity: number[];
  itemScale: number[];
  labelOpacity: number[];
  pillStart: number;
  pillSize: number;
  pillOpacity: number;
  searchOpacity: number;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** Piecewise-linear read of a sampled spring curve at time fraction `p`. Never reads the DOM. */
function sampleCurve(curve: readonly number[], p: number): number {
  const count = curve.length;
  if (count === 0) return p;
  if (p <= 0) return curve[0] ?? 0;
  if (p >= 1) return curve[count - 1] ?? 1;
  const scaled = p * (count - 1);
  const index = Math.floor(scaled);
  const a = curve[index] ?? 0;
  const b = curve[index + 1] ?? a;
  return lerp(a, b, scaled - index);
}

export function useTabBarEngine(options: TabBarEngineOptions): TabBarEngine {
  // -------------------------------------------------------------------------
  // Elements and closure state
  // -------------------------------------------------------------------------

  let rootEl: HTMLElement | null = null;
  let barEl: HTMLElement | null = null;
  let shadowEl: HTMLElement | null = null;
  let glassEl: HTMLElement | null = null;
  let pillEl: HTMLElement | null = null;
  let itemsEl: HTMLElement | null = null;
  let ghostsEl: HTMLElement | null = null;
  let searchEl: HTMLElement | null = null;

  let cfg: TabBarEngineConfig = options.getConfig();
  let metrics: Metrics = emptyMetrics();
  let pose: Pose = emptyPose();

  let mode: TabBarMode = 'bar';
  let minimized = false;
  let animating = false;

  /** Set at the start of a transition so an interruption can resume from the exact live values. */
  let startPose: Pose | null = null;
  let curve: readonly number[] = [];
  let duration = 0;
  let anims: Animation[] = [];

  let snapshot: ItemSnapshot[] = [];
  let snapshotPillStart = 0;
  let snapshotPillSize = 0;
  let snapshotTaken = false;

  let scrollEl: HTMLElement | Window | null = null;
  let lastScrollTop = 0;
  let scrollRun = 0;
  let scrollRaf = 0;

  let reduceMotion = false;
  let motionQuery: MediaQueryList | null = null;
  let hostObserver: ResizeObserver | null = null;
  let itemsObserver: ResizeObserver | null = null;
  let orientationPending = false;
  /** Set when measure() resolved a different axis than the DOM is currently laid out for. */
  let axisDirty = false;

  function emptyMetrics(): Metrics {
    return {
      vertical: false,
      barSize: MIN_BAR_SIZE,
      barCross: MIN_BAR_SIZE,
      keys: [],
      els: [],
      labels: [],
      disabled: [],
      starts: [],
      sizes: [],
      iconCentres: [],
    };
  }

  function emptyPose(): Pose {
    return {
      glassStart: 0,
      glassSize: MIN_BAR_SIZE,
      shift: [],
      itemOpacity: [],
      itemScale: [],
      labelOpacity: [],
      pillStart: 0,
      pillSize: 0,
      pillOpacity: 0,
      searchOpacity: 0,
    };
  }

  // -------------------------------------------------------------------------
  // Element resolution and measurement
  // -------------------------------------------------------------------------

  function resolveElements(): void {
    barEl = options.getPart('bar');
    shadowEl = options.getPart('shadow');
    glassEl = options.getPart('glass');
    pillEl = options.getPart('pill');
    itemsEl = options.getPart('items');
    ghostsEl = options.getPart('ghosts');
    searchEl = options.getPart('search');
  }

  function resolveVertical(): boolean {
    if (cfg.orientation === 'vertical') return true;
    if (cfg.orientation === 'horizontal') return false;
    // Measure the HOST, not the root: once the rail is on, the root itself is narrow and reading
    // its own width would immediately flip the decision back and oscillate.
    const host = rootEl?.parentElement ?? null;
    const width = host === null ? 0 : host.clientWidth;
    return (width > 0 ? width : window.innerWidth) >= cfg.sidebarAt;
  }

  /** One layout-read batch. Never called from a scroll handler or a keyframe builder. */
  function measure(): void {
    cfg = options.getConfig();
    resolveElements();
    const bar = barEl;
    const items = itemsEl;
    if (bar === null || items === null) {
      metrics = emptyMetrics();
      return;
    }

    const wasVertical = metrics.vertical;
    const vertical = resolveVertical();
    const barRect = bar.getBoundingClientRect();
    const next: Metrics = {
      vertical,
      barSize: Math.max(MIN_BAR_SIZE, vertical ? barRect.height : barRect.width),
      barCross: Math.max(MIN_BAR_SIZE, vertical ? barRect.width : barRect.height),
      keys: [],
      els: [],
      labels: [],
      disabled: [],
      starts: [],
      sizes: [],
      iconCentres: [],
    };

    for (const el of items.querySelectorAll<HTMLElement>(':scope > [data-tb-item]')) {
      const key = el.dataset.tbKey;
      if (key === undefined) continue;
      // Rects are read while the rest transform is identity, so no un-transform maths is needed:
      // park() always restores `translate3d(0,0,0) scale(1)` before any measurement can happen.
      const rect = el.getBoundingClientRect();
      const icon = el.querySelector<HTMLElement>(':scope [data-tb-icon]');
      const iconRect = icon === null ? rect : icon.getBoundingClientRect();
      next.keys.push(key);
      next.els.push(el);
      next.labels.push(el.querySelector<HTMLElement>(':scope [data-tb-label]'));
      next.disabled.push(el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true');
      next.starts.push(vertical ? rect.top - barRect.top : rect.left - barRect.left);
      next.sizes.push(vertical ? rect.height : rect.width);
      next.iconCentres.push(
        vertical
          ? iconRect.top + iconRect.height / 2 - barRect.top
          : iconRect.left + iconRect.width / 2 - barRect.left,
      );
    }

    metrics = next;
    if (wasVertical !== vertical) {
      clearAxisStyles();
      // The rects above were read while the OLD orientation class was still on the root, so they
      // describe the wrong axis. Tell the SFC to swap the class and let park() re-read afterwards.
      axisDirty = true;
      options.onVerticalChange(vertical);
    }
  }

  /** The main-axis size property flips with the orientation; stale values would pin the old axis. */
  function clearAxisStyles(): void {
    for (const el of [shadowEl, glassEl, pillEl]) {
      if (el === null) continue;
      el.style.width = '';
      el.style.height = '';
    }
  }

  /**
   * Re-read the props snapshot.
   *
   * Called at the head of every entry point rather than only from measure(), so a prop that has no
   * layout consequence - `glassDuringMotion`, the spring, the scroll thresholds - still takes
   * effect on the very next transition instead of waiting for something to force a re-measure.
   */
  function syncConfig(): void {
    cfg = options.getConfig();
  }

  function activeIndex(): number {
    const name = options.getActive();
    return metrics.keys.indexOf(name);
  }

  // -------------------------------------------------------------------------
  // Poses
  // -------------------------------------------------------------------------

  function pillGeometry(index: number): { start: number; size: number } {
    const start = metrics.starts[index];
    const size = metrics.sizes[index];
    if (start === undefined || size === undefined) return { start: 0, size: 0 };
    const inset = Math.min(cfg.pillInset, size / 2);
    return { start: start + inset, size: Math.max(0, size - inset * 2) };
  }

  function buildPose(nextMode: TabBarMode, nextMinimized: boolean): Pose {
    const count = metrics.keys.length;
    const index = activeIndex();
    const pill = index >= 0 ? pillGeometry(index) : { start: pose.pillStart, size: pose.pillSize };

    const shift = new Array<number>(count).fill(0);
    const itemOpacity = new Array<number>(count).fill(1);
    const itemScale = new Array<number>(count).fill(1);
    const labelOpacity = new Array<number>(count).fill(1);

    if (nextMode === 'search') {
      return {
        glassStart: 0,
        glassSize: metrics.barSize,
        shift,
        itemOpacity: itemOpacity.map(() => 0),
        itemScale: itemScale.map(() => 0.92),
        labelOpacity,
        pillStart: pill.start,
        pillSize: pill.size,
        pillOpacity: 0,
        searchOpacity: 1,
      };
    }

    if (nextMinimized) {
      const size = clamp(cfg.minimizedSize, MIN_BAR_SIZE, metrics.barSize);
      const centre = metrics.barSize / 2;
      for (let i = 0; i < count; i += 1) {
        // Collapse every tab onto the bar's centre so the selected ICON - not the selected box -
        // lands dead centre of the compact capsule.
        shift[i] = centre - (metrics.iconCentres[i] ?? centre);
        itemOpacity[i] = i === index ? 1 : 0;
        labelOpacity[i] = cfg.minimizedLabels && i === index ? 1 : 0;
      }
      return {
        glassStart: (metrics.barSize - size) / 2,
        glassSize: size,
        shift,
        itemOpacity,
        itemScale,
        labelOpacity,
        pillStart: pill.start,
        pillSize: pill.size,
        pillOpacity: 0,
        searchOpacity: 0,
      };
    }

    return {
      glassStart: 0,
      glassSize: metrics.barSize,
      shift,
      itemOpacity,
      itemScale,
      labelOpacity,
      pillStart: pill.start,
      pillSize: pill.size,
      pillOpacity: index >= 0 ? 1 : 0,
      searchOpacity: 0,
    };
  }

  function lerpList(a: readonly number[], b: readonly number[], t: number, fallback: number) {
    const out = new Array<number>(b.length);
    for (let i = 0; i < b.length; i += 1) {
      out[i] = lerp(a[i] ?? fallback, b[i] ?? fallback, t);
    }
    return out;
  }

  function lerpPose(a: Pose, b: Pose, t: number): Pose {
    return {
      glassStart: lerp(a.glassStart, b.glassStart, t),
      glassSize: lerp(a.glassSize, b.glassSize, t),
      shift: lerpList(a.shift, b.shift, t, 0),
      itemOpacity: lerpList(a.itemOpacity, b.itemOpacity, t, 1),
      itemScale: lerpList(a.itemScale, b.itemScale, t, 1),
      labelOpacity: lerpList(a.labelOpacity, b.labelOpacity, t, 1),
      pillStart: lerp(a.pillStart, b.pillStart, t),
      pillSize: lerp(a.pillSize, b.pillSize, t),
      pillOpacity: lerp(a.pillOpacity, b.pillOpacity, t),
      searchOpacity: lerp(a.searchOpacity, b.searchOpacity, t),
    };
  }

  // -------------------------------------------------------------------------
  // Writes
  // -------------------------------------------------------------------------

  function mainTranslate(value: number): string {
    return metrics.vertical
      ? `translate3d(0,${value.toFixed(2)}px,0)`
      : `translate3d(${value.toFixed(2)}px,0,0)`;
  }

  function pillTransform(start: number, main: number, cross: number): string {
    const scale = metrics.vertical
      ? `scale3d(${cross.toFixed(4)},${main.toFixed(4)},1)`
      : `scale3d(${main.toFixed(4)},${cross.toFixed(4)},1)`;
    return `${mainTranslate(start)} ${scale}`;
  }

  function itemTransform(shift: number, scale: number): string {
    return `${mainTranslate(shift)} scale(${scale.toFixed(4)})`;
  }

  function writeMainSize(el: HTMLElement, size: number): void {
    if (metrics.vertical) el.style.height = `${size.toFixed(2)}px`;
    else el.style.width = `${size.toFixed(2)}px`;
  }

  function applyPose(next: Pose): void {
    if (glassEl !== null) {
      writeMainSize(glassEl, next.glassSize);
      glassEl.style.transform = mainTranslate(next.glassStart);
    }
    if (shadowEl !== null) {
      writeMainSize(shadowEl, next.glassSize);
      shadowEl.style.transform = mainTranslate(next.glassStart);
    }
    if (pillEl !== null) {
      writeMainSize(pillEl, next.pillSize);
      pillEl.style.transform = pillTransform(next.pillStart, 1, 1);
      pillEl.style.opacity = `${next.pillOpacity}`;
    }
    for (let i = 0; i < metrics.els.length; i += 1) {
      const el = metrics.els[i];
      if (el === undefined) continue;
      el.style.transform = itemTransform(next.shift[i] ?? 0, next.itemScale[i] ?? 1);
      el.style.opacity = `${clamp(next.itemOpacity[i] ?? 1, 0, 1)}`;
      const label = metrics.labels[i];
      if (label !== null && label !== undefined) {
        label.style.opacity = `${clamp(next.labelOpacity[i] ?? 1, 0, 1)}`;
      }
    }
    if (searchEl !== null) searchEl.style.opacity = `${clamp(next.searchOpacity, 0, 1)}`;
    pose = next;
  }

  /**
   * Hit-testability and assistive-technology visibility, applied only at rest.
   *
   * Opacity 0 still receives pointer events and is still announced, so a faded-out tab strip has
   * to be taken out of the tree explicitly. Doing this at rest rather than per frame means a
   * transition never mutates attributes that would invalidate style on the animating subtree.
   */
  function applyAccess(): void {
    const searching = mode === 'search';
    if (searchEl !== null) {
      // Explicitly `visible`, never an empty string: the stylesheet's own rule is `hidden`, so
      // clearing the inline value would leave the field unfocusable and defeat openSearch().
      searchEl.style.visibility = searching ? 'visible' : 'hidden';
      if (searching) searchEl.removeAttribute('inert');
      else searchEl.setAttribute('inert', '');
    }
    if (itemsEl !== null) {
      if (searching) itemsEl.setAttribute('inert', '');
      else itemsEl.removeAttribute('inert');
    }
    const index = activeIndex();
    for (let i = 0; i < metrics.els.length; i += 1) {
      const el = metrics.els[i];
      if (el === undefined) continue;
      // While minimized only the selected tab is visible, so the rest must stop being reachable.
      const hidden = minimized && i !== index;
      el.style.pointerEvents = hidden ? 'none' : '';
      if (hidden) el.setAttribute('aria-hidden', 'true');
      else el.removeAttribute('aria-hidden');
    }
  }

  function setWillChange(on: boolean): void {
    const value = on ? 'transform' : '';
    if (glassEl !== null) glassEl.style.willChange = value;
    if (shadowEl !== null) shadowEl.style.willChange = value;
    if (pillEl !== null) pillEl.style.willChange = on ? 'transform, opacity' : '';
    for (const el of metrics.els) el.style.willChange = on ? 'transform, opacity' : '';
  }

  /**
   * Drop the live backdrop for the duration of a resize when asked to.
   *
   * The class is toggled on the BAR rather than the glass so the selector can also flatten the
   * inner specular highlight, which reads as a smear once the blur behind it is gone.
   */
  function setGlassMotion(active: boolean): void {
    if (barEl === null) return;
    barEl.classList.toggle('tab-bar__bar--frozen', active && cfg.glassDuringMotion === 'freeze');
  }

  function park(): void {
    cancelAnims();
    measure();
    if (axisDirty) {
      // Vue has been told to swap the orientation class but has not patched yet. Re-park on the
      // next tick, which still lands before paint, rather than committing measurements taken
      // against the outgoing axis.
      axisDirty = false;
      void nextTick(park);
      return;
    }
    applyPose(buildPose(mode, minimized));
    applyAccess();
    setWillChange(false);
    setGlassMotion(false);
    animating = false;
    report();
  }

  function report(): void {
    const index = activeIndex();
    cfg.stateFn?.({
      mode,
      minimized,
      vertical: metrics.vertical,
      active: index >= 0 ? metrics.keys[index] : undefined,
      activeIndex: index,
    });
  }

  // -------------------------------------------------------------------------
  // Transitions
  // -------------------------------------------------------------------------

  function springSpec(): SpringSpec {
    return {
      stiffness: cfg.stiffness,
      damping: cfg.damping,
      mass: cfg.mass,
      maxDuration: cfg.maxDuration,
    };
  }

  function cancelAnims(): void {
    for (const anim of anims) anim.cancel();
    anims = [];
    startPose = null;
  }

  /**
   * Freeze an in-flight transition at its current visual values.
   *
   * The live pose is reconstructed from elapsed TIME and the sampled curve rather than from
   * `getComputedStyle`, so interrupting a transition costs no layout read at all.
   */
  function adoptInFlight(): void {
    if (!animating || startPose === null) {
      cancelAnims();
      return;
    }
    const elapsed = Number(anims[0]?.currentTime ?? duration);
    const progress = duration > 0 ? clamp(elapsed / duration, 0, 1) : 1;
    const live = lerpPose(startPose, pose, sampleCurve(curve, progress));
    cancelAnims();
    applyPose(live);
    animating = false;
  }

  /**
   * Shape an opacity ramp so a fade-out finishes early and a fade-in starts late.
   *
   * See `fadeFraction` in the props: this is what keeps items invisible before the shrinking
   * capsule could clip them, without an `overflow: hidden` that would break the backdrop on iOS.
   */
  function fadeAt(progress: number, from: number, to: number): number {
    const span = clamp(cfg.fadeFraction, 0.05, 1);
    const p = clamp(progress, 0, 1);
    const shaped = to < from ? p / span : (p - (1 - span)) / span;
    return clamp(lerp(from, to, clamp(shaped, 0, 1)), 0, 1);
  }

  function transitionTo(target: Pose): Promise<void> {
    if (animating) adoptInFlight();
    const from = pose;
    const bar = barEl;

    if (bar === null || !bar.isConnected || reduceMotion) {
      applyPose(target);
      applyAccess();
      report();
      return Promise.resolve();
    }

    const spring = springEasing(springSpec(), 0);
    curve = spring.samples;
    duration = spring.duration;
    startPose = from;
    pose = target;
    animating = true;

    // Access flags are applied UP FRONT for anything becoming reachable and at settle for anything
    // becoming unreachable, so focus can move into the search field while it is still fading in.
    if (mode === 'search' && searchEl !== null) {
      searchEl.style.visibility = 'visible';
      searchEl.removeAttribute('inert');
    }
    if (mode !== 'search' && itemsEl !== null) itemsEl.removeAttribute('inert');

    setWillChange(true);
    const resizes = Math.abs(target.glassSize - from.glassSize) > EPSILON;
    setGlassMotion(resizes);

    const timing: KeyframeAnimationOptions = { duration, easing: 'linear', fill: 'forwards' };
    const batch: Animation[] = [];

    // The glass keyframes carry `width`/`height` only when the capsule actually resizes. A plain
    // selection change must not drag the backdrop through a per-frame re-filter for nothing.
    const moves = Math.abs(target.glassStart - from.glassStart) > EPSILON;
    if (resizes || moves) {
      for (const el of [glassEl, shadowEl]) {
        if (el === null) continue;
        const frames = curve.map((p) => {
          const frame: Keyframe = { transform: mainTranslate(lerp(from.glassStart, target.glassStart, p)) };
          if (resizes) {
            const size = `${lerp(from.glassSize, target.glassSize, p).toFixed(2)}px`;
            if (metrics.vertical) frame.height = size;
            else frame.width = size;
          }
          return frame;
        });
        batch.push(el.animate(frames, timing));
      }
    }

    if (pillEl !== null) {
      const sizeRatio = from.pillSize > EPSILON ? target.pillSize / from.pillSize : 1;
      const travel = Math.abs(target.pillStart - from.pillStart);
      // The liquid stretch: a bulge along the direction of travel that peaks mid-flight and is
      // paid back as a cross-axis squash, scaled by how far the pill has to go.
      const bulge = cfg.pillStretch * clamp(travel / Math.max(metrics.barSize, 1), 0, 1);
      const frames = curve.map((p) => {
        const stretch = 1 + bulge * Math.sin(Math.PI * clamp(p, 0, 1));
        const squash = 1 - (stretch - 1) * cfg.pillSquash;
        return {
          transform: pillTransform(
            lerp(from.pillStart, target.pillStart, p),
            lerp(1, sizeRatio, p) * stretch,
            squash,
          ),
          opacity: `${fadeAt(p, from.pillOpacity, target.pillOpacity)}`,
        };
      });
      batch.push(pillEl.animate(frames, timing));
    }

    for (let i = 0; i < metrics.els.length; i += 1) {
      const el = metrics.els[i];
      if (el === undefined) continue;
      const fromOpacity = from.itemOpacity[i] ?? 1;
      const toOpacity = target.itemOpacity[i] ?? 1;
      const frames = curve.map((p) => ({
        transform: itemTransform(
          lerp(from.shift[i] ?? 0, target.shift[i] ?? 0, p),
          lerp(from.itemScale[i] ?? 1, target.itemScale[i] ?? 1, p),
        ),
        opacity: `${fadeAt(p, fromOpacity, toOpacity)}`,
      }));
      batch.push(el.animate(frames, timing));

      const label = metrics.labels[i];
      const fromLabel = from.labelOpacity[i] ?? 1;
      const toLabel = target.labelOpacity[i] ?? 1;
      if (label !== null && label !== undefined && Math.abs(toLabel - fromLabel) > 0.01) {
        const labelFrames = curve.map((p) => ({ opacity: `${fadeAt(p, fromLabel, toLabel)}` }));
        batch.push(label.animate(labelFrames, timing));
      }
    }

    if (searchEl !== null && Math.abs(target.searchOpacity - from.searchOpacity) > 0.01) {
      const frames = curve.map((p) => ({
        opacity: `${fadeAt(p, from.searchOpacity, target.searchOpacity)}`,
      }));
      batch.push(searchEl.animate(frames, timing));
    }

    anims = batch;
    if (batch.length === 0) {
      settle(batch);
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      void Promise.allSettled(batch.map((anim) => anim.finished)).then(() => {
        // A superseded batch must never settle state that a newer transition now owns.
        if (batch !== anims) {
          resolve();
          return;
        }
        settle(batch);
        resolve();
      });
    });
  }

  function settle(batch: Animation[]): void {
    anims = [];
    startPose = null;
    animating = false;
    for (const anim of batch) anim.cancel();
    // Re-apply from the pose rather than leaving `fill: forwards` in place: a filled animation
    // keeps a compositor layer alive and pins sub-pixel residue into the committed rest state.
    applyPose(pose);
    applyAccess();
    setWillChange(false);
    setGlassMotion(false);
    report();
  }

  function goTo(nextMode: TabBarMode, nextMinimized: boolean): Promise<void> {
    if (rootEl === null) return Promise.resolve();
    syncConfig();
    const modeChanged = nextMode !== mode;
    const minimizedChanged = nextMinimized !== minimized;
    mode = nextMode;
    minimized = nextMinimized;
    if (modeChanged) options.onModeChange(mode);
    if (minimizedChanged) options.onMinimizedChange(minimized);
    return transitionTo(buildPose(mode, minimized));
  }

  // -------------------------------------------------------------------------
  // Item-set morph
  // -------------------------------------------------------------------------

  function clearGhosts(): void {
    if (ghostsEl !== null) ghostsEl.replaceChildren();
    snapshot = [];
    snapshotTaken = false;
  }

  function beforeItemsChange(): void {
    if (rootEl === null || barEl === null || ghostsEl === null) return;
    // A morph is only meaningful against the full-size tab strip. From any other state the honest
    // answer is to re-park into the new layout, which afterItemsChange() does.
    if (mode !== 'bar' || minimized) {
      clearGhosts();
      return;
    }
    if (animating) adoptInFlight();

    const barRect = barEl.getBoundingClientRect();
    snapshot = [];
    const clones = document.createDocumentFragment();
    for (const el of metrics.els) {
      const key = el.dataset.tbKey;
      if (key === undefined) continue;
      const rect = el.getBoundingClientRect();
      snapshot.push({
        key,
        dx: rect.left - barRect.left,
        dy: rect.top - barRect.top,
        w: rect.width,
        h: rect.height,
      });

      const ghost = el.cloneNode(true) as HTMLElement;
      // Strip the identity the clone inherited. A ghost that still answered to `[data-tb-item]`
      // would be picked up by consumer styling and by any selector that is not scoped to the
      // item container, and its stale `role="tab"` would sit in the tab list twice.
      delete ghost.dataset.tbItem;
      delete ghost.dataset.tbKey;
      ghost.removeAttribute('role');
      ghost.removeAttribute('aria-selected');
      ghost.removeAttribute('id');
      ghost.dataset.tbGhost = key;
      ghost.setAttribute('aria-hidden', 'true');
      ghost.setAttribute('inert', '');
      ghost.tabIndex = -1;
      ghost.style.cssText =
        `position:absolute;margin:0;left:${rect.left - barRect.left}px;` +
        `top:${rect.top - barRect.top}px;width:${rect.width}px;height:${rect.height}px;` +
        `transform:none;opacity:1;display:none;`;
      clones.appendChild(ghost);
    }
    snapshotPillStart = pose.pillStart;
    snapshotPillSize = pose.pillSize;
    ghostsEl.replaceChildren(clones);
    snapshotTaken = true;
  }

  function afterItemsChange(): void {
    if (rootEl === null) return;
    if (!snapshotTaken || reduceMotion) {
      clearGhosts();
      park();
      return;
    }
    snapshotTaken = false;

    const previous = new Map(snapshot.map((entry) => [entry.key, entry]));
    measure();
    // The orientation path already swapped the class before handing control here, so a flip
    // detected by that measure() is stale news and must not schedule a re-park mid-morph.
    axisDirty = false;
    const target = buildPose('bar', false);
    const spring = springEasing(springSpec(), 0);
    const timing: KeyframeAnimationOptions = {
      duration: spring.duration,
      easing: spring.easing,
      fill: 'forwards',
    };
    const fadeTiming: KeyframeAnimationOptions = {
      duration: Math.round(spring.duration * clamp(cfg.fadeFraction, 0.05, 1)),
      easing: 'ease-out',
      fill: 'forwards',
    };

    // Ghosts whose key survived the patch are redundant. Dropping them here is invisible: both
    // halves of the morph run inside one frame, before the browser paints either.
    const ghosts = ghostsEl === null ? [] : [...ghostsEl.children];
    const batch: Animation[] = [];
    for (const node of ghosts) {
      if (!(node instanceof HTMLElement)) continue;
      const key = node.dataset.tbGhost;
      if (key === undefined || metrics.keys.includes(key)) {
        node.remove();
        continue;
      }
      node.style.display = '';
      batch.push(
        node.animate(
          [
            { transform: 'scale(1)', opacity: 1 },
            { transform: 'scale(0.86)', opacity: 0 },
          ],
          { duration: spring.duration, easing: 'ease-out', fill: 'forwards' },
        ),
      );
    }

    applyPose(target);
    setWillChange(true);

    const barRect = barEl?.getBoundingClientRect() ?? new DOMRect();
    for (let i = 0; i < metrics.els.length; i += 1) {
      const el = metrics.els[i];
      const key = metrics.keys[i];
      if (el === undefined || key === undefined) continue;
      const old = previous.get(key);
      if (old === undefined) {
        batch.push(
          el.animate([{ transform: 'scale(0.86)' }, { transform: 'scale(1)' }], timing),
          el.animate([{ opacity: 0 }, { opacity: 1 }], {
            ...fadeTiming,
            delay: spring.duration - (fadeTiming.duration as number),
          }),
        );
        continue;
      }
      // Invert on both axes so a horizontal-bar to vertical-rail change morphs with the same code.
      const rect = el.getBoundingClientRect();
      const dx = old.dx - (rect.left - barRect.left);
      const dy = old.dy - (rect.top - barRect.top);
      if (Math.abs(dx) < EPSILON && Math.abs(dy) < EPSILON) continue;
      batch.push(
        el.animate(
          [
            { transform: `translate3d(${dx.toFixed(2)}px,${dy.toFixed(2)}px,0)` },
            { transform: 'translate3d(0,0,0)' },
          ],
          timing,
        ),
      );
    }

    if (pillEl !== null && target.pillOpacity > 0) {
      const index = activeIndex();
      const survived = index >= 0 && previous.has(metrics.keys[index] ?? '');
      if (survived && snapshotPillSize > EPSILON) {
        // Reuse the running pill geometry as the animation's base so the size change is a scale
        // rather than a second per-frame width animation.
        writeMainSize(pillEl, snapshotPillSize);
        const ratio = target.pillSize / snapshotPillSize;
        batch.push(
          pillEl.animate(
            [
              { transform: pillTransform(snapshotPillStart, 1, 1) },
              { transform: pillTransform(target.pillStart, ratio, 1) },
            ],
            timing,
          ),
        );
        const finalSize = target.pillSize;
        void batch[batch.length - 1]?.finished.finally(() => {
          if (pillEl !== null) writeMainSize(pillEl, finalSize);
        });
      } else {
        batch.push(pillEl.animate([{ opacity: 0 }, { opacity: target.pillOpacity }], fadeTiming));
      }
    }

    anims = batch;
    animating = batch.length > 0;
    startPose = null;
    if (!animating) {
      clearGhosts();
      park();
      return;
    }
    void Promise.allSettled(batch.map((anim) => anim.finished)).then(() => {
      if (batch !== anims) return;
      clearGhosts();
      park();
    });
  }

  // -------------------------------------------------------------------------
  // Scroll-driven minimize
  // -------------------------------------------------------------------------

  function resolveScrollTarget(): HTMLElement | Window | null {
    const target = cfg.scrollTarget;
    if (target === null) return null;
    if (typeof target !== 'string') return target;
    if (target === 'window') return window;
    const found = document.querySelector<HTMLElement>(target);
    if (found === null && import.meta.env.DEV) {
      console.warn(`[TabBar] scrollTarget matched no element: ${target}`);
    }
    return found;
  }

  function scrollTop(): number {
    if (scrollEl === null) return 0;
    // iOS rubber-banding reports negative offsets; clamping keeps the reveal test honest.
    return Math.max(0, scrollEl instanceof Window ? scrollEl.scrollY : scrollEl.scrollTop);
  }

  function bindScroll(): void {
    unbindScroll();
    if (!cfg.minimize) return;
    scrollEl = resolveScrollTarget();
    if (scrollEl === null) return;
    lastScrollTop = scrollTop();
    scrollRun = 0;
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
  }

  function unbindScroll(): void {
    if (scrollRaf !== 0) {
      cancelAnimationFrame(scrollRaf);
      scrollRaf = 0;
    }
    scrollEl?.removeEventListener('scroll', onScroll);
    scrollEl = null;
  }

  function onScroll(): void {
    if (scrollRaf !== 0) return;
    scrollRaf = requestAnimationFrame(evaluateScroll);
  }

  function evaluateScroll(): void {
    scrollRaf = 0;
    syncConfig();
    const top = scrollTop();
    const delta = top - lastScrollTop;
    lastScrollTop = top;
    if (!cfg.minimize || cfg.disabled || mode === 'search') return;

    if (top <= cfg.revealOffset) {
      scrollRun = 0;
      if (minimized) void goTo(mode, false);
      return;
    }
    if (delta === 0) return;
    // Reset the run on a direction change so a flick back up cannot be swallowed by a long run.
    if (delta > 0 !== scrollRun > 0) scrollRun = 0;
    scrollRun += delta;
    if (scrollRun >= cfg.minimizeThreshold) {
      scrollRun = 0;
      if (!minimized) void goTo(mode, true);
    } else if (scrollRun <= -cfg.minimizeThreshold) {
      scrollRun = 0;
      if (minimized) void goTo(mode, false);
    }
  }

  // -------------------------------------------------------------------------
  // Public transitions
  // -------------------------------------------------------------------------

  function canSelect(name: string): boolean {
    const index = metrics.keys.indexOf(name);
    return index >= 0 && metrics.disabled[index] !== true;
  }

  function keyAt(delta: number, absolute = false): string | undefined {
    const enabled: number[] = [];
    for (let i = 0; i < metrics.keys.length; i += 1) {
      if (metrics.disabled[i] !== true) enabled.push(i);
    }
    if (enabled.length === 0) return undefined;
    if (absolute) {
      const index = enabled[clamp(delta, 0, enabled.length - 1)];
      return index === undefined ? undefined : metrics.keys[index];
    }
    const current = enabled.indexOf(activeIndex());
    // Wrap, which is what a tablist is expected to do with arrow keys.
    const next = ((current < 0 ? 0 : current + delta) % enabled.length + enabled.length) % enabled.length;
    const index = enabled[next];
    return index === undefined ? undefined : metrics.keys[index];
  }

  function onModelChange(): void {
    if (rootEl === null) return;
    syncConfig();
    // Only the pill and the minimized visibility flags depend on the selection, and both are
    // derived by buildPose(), so a selection change is just another transition.
    void transitionTo(buildPose(mode, minimized));
    applyAccess();
  }

  function setMinimized(value: boolean): Promise<void> {
    scrollRun = 0;
    if (value === minimized) return Promise.resolve();
    return goTo(mode, value);
  }

  function openSearch(): Promise<void> {
    if (mode === 'search') return Promise.resolve();
    // Everything before the first await runs inside the caller's user-gesture task. iOS only opens
    // the virtual keyboard for a focus() that happens there, and only on a visible element, so the
    // field is unhidden and focused here rather than after the morph.
    if (searchEl !== null) {
      searchEl.style.visibility = 'visible';
      searchEl.removeAttribute('inert');
    }
    // Resolved AFTER the field is made visible and non-inert, because neither an `inert` subtree
    // nor a `visibility: hidden` element will accept focus.
    options.getPart('search-input')?.focus({ preventScroll: true });
    return goTo('search', false);
  }

  function closeSearch(): Promise<void> {
    if (mode !== 'search') return Promise.resolve();
    // `contains` is inclusive, so this also covers focus sitting on the input itself. Blurring
    // before the morph starts lets the virtual keyboard retract alongside it rather than after.
    const input = options.getPart('search-input');
    if (input !== null && input.contains(document.activeElement)) input.blur();
    return goTo('bar', minimized);
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  function onMotionChange(event: MediaQueryListEvent): void {
    reduceMotion = event.matches;
  }

  function handleHostResize(): void {
    cfg = options.getConfig();
    const wasVertical = metrics.vertical;
    const vertical = resolveVertical();
    if (vertical === wasVertical) {
      // A plain resize only changes geometry, and re-parking is cheaper than a morph nobody asked
      // for. An in-flight transition is abandoned because its keyframes describe the old box.
      if (animating) adoptInFlight();
      park();
      return;
    }
    if (orientationPending) return;
    orientationPending = true;
    // Snapshot BEFORE Vue swaps the orientation class, then invert once the new layout exists.
    // nextTick lands after the patch but still before paint, so the rail never flashes unmorphed.
    beforeItemsChange();
    options.onVerticalChange(vertical);
    void nextTick(() => {
      orientationPending = false;
      afterItemsChange();
    });
  }

  function handleItemsResize(): void {
    // Fired by font loading, a label change or a badge appearing. Geometry only - never a morph.
    if (animating || orientationPending || snapshotTaken) return;
    park();
  }

  function mount(root: HTMLElement): void {
    rootEl = root;
    cfg = options.getConfig();
    resolveElements();

    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reduceMotion = motionQuery.matches;
    motionQuery.addEventListener('change', onMotionChange);

    measure();
    options.onVerticalChange(metrics.vertical);
    park();
    bindScroll();

    const host = root.parentElement ?? root;
    hostObserver = new ResizeObserver(handleHostResize);
    hostObserver.observe(host);
    if (itemsEl !== null) {
      itemsObserver = new ResizeObserver(handleItemsResize);
      itemsObserver.observe(itemsEl);
    }

    if (import.meta.env.DEV) {
      if (root.clientWidth === 0 && root.clientHeight === 0) {
        console.warn(
          '[TabBar] the root has zero size. Give its parent a definite size, or use the fixed prop.',
        );
      }
      const parent = root.parentElement;
      if (parent !== null && getComputedStyle(parent).position === 'static') {
        console.warn(
          '[TabBar] the bar is absolutely positioned and needs a positioned parent. Add ' +
            'class="relative-position" to the parent, or use the fixed prop.',
        );
      }
    }
  }

  function destroy(): void {
    cancelAnims();
    unbindScroll();
    hostObserver?.disconnect();
    hostObserver = null;
    itemsObserver?.disconnect();
    itemsObserver = null;
    motionQuery?.removeEventListener('change', onMotionChange);
    motionQuery = null;
    clearGhosts();
    rootEl = null;
    barEl = null;
    shadowEl = null;
    glassEl = null;
    pillEl = null;
    itemsEl = null;
    ghostsEl = null;
    searchEl = null;
    metrics = emptyMetrics();
  }

  function remeasure(): void {
    if (animating) adoptInFlight();
    cfg = options.getConfig();
    bindScroll();
    park();
  }

  return {
    mount,
    destroy,
    park,
    remeasure,
    onModelChange,
    beforeItemsChange,
    afterItemsChange,
    canSelect,
    keyAt,
    setMinimized,
    openSearch,
    closeSearch,
    isAnimating: () => animating,
    isMinimized: () => minimized,
    isVertical: () => metrics.vertical,
    getMode: () => mode,
  };
}
