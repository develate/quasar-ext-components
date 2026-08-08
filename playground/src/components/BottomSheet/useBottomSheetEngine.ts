import { nextTick } from 'vue';
import { springEasing } from '../spring';
import type {
  BottomSheetEngine,
  BottomSheetEngineConfig,
  BottomSheetEngineOptions,
  BottomSheetHeight,
  BottomSheetSnap,
} from './types';

interface Sample {
  y: number;
  t: number;
}

type Owner = 'none' | 'pending' | 'sheet' | 'content' | 'handoff';
type SnapTarget = { kind: 'snap'; index: number } | { kind: 'dismiss' };

const MIN_SHEET_HEIGHT = 44;
const SAMPLE_WINDOW = 100;
const MIN_SAMPLE_SPAN = 8;
const MAX_SAMPLES = 6;
const SWALLOW_CLICK_WINDOW = 400;
const SCROLL_TOP_EPSILON = 1;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** Input types that never raise a virtual keyboard, so a drag leaves their focus alone. */
const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

/** `document.activeElement` stops at a shadow host, so descend to the element that really has it. */
function deepActiveElement(): Element | null {
  let element: Element | null = document.activeElement;
  while (element !== null) {
    const inner = element.shadowRoot?.activeElement ?? null;
    if (inner === null) break;
    element = inner;
  }
  return element;
}

function isTextEntry(element: Element | null): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement) return true;
  return element instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(element.type);
}

/**
 * Drop the caret - and with it the virtual keyboard - when the drag takes over.
 *
 * Called from beginDrag(), never from pointerdown: until ownership is decided the gesture may still
 * turn out to be a content scroll or a tap, and blurring on every touch would make the keyboard
 * flicker on the way to a field the user is trying to reach.
 */
function blurTextEntry(): void {
  const element = deepActiveElement();
  if (isTextEntry(element)) element.blur();
}

/**
 * The pixel half of BottomSheet.
 *
 * Vue owns structure and named-slot content. This closure owns geometry and pixels: a drag frame
 * contains only transform/opacity writes and a callback, with no reactive reads, layout reads or
 * renders. Release animation is handed to WAAPI as sampled spring timing.
 *
 * Scroll handoff is constrained by the platform:
 *  1. touch-action is latched at touchstart, so changing it mid-gesture cannot transfer ownership;
 *  2. once a browser owns a scroll, iOS ignores a later preventDefault and pointermove may already
 *     be non-cancelable;
 *  3. overflow:hidden can stop an in-flight scroll, but may clamp scrollTop and is safe only at 0.
 *
 * Therefore ownership is classified at pointerdown. A scroller already below the top keeps the
 * gesture. The one safe mid-gesture transfer is sheet -> content after the sheet reaches its
 * tallest step; that tail is driven through scrollTop and intentionally has no inertia.
 */
export function useBottomSheetEngine(options: BottomSheetEngineOptions): BottomSheetEngine {
  // -------------------------------------------------------------------------
  // Constants, elements and closure state
  // -------------------------------------------------------------------------

  let rootEl: HTMLElement | null = null;
  let sheetEl: HTMLElement | null = null;
  let scrollerEl: HTMLElement | null = null;
  let contentEl: HTMLElement | null = null;
  let grabEl: HTMLElement | null = null;
  let scrimEl: HTMLElement | null = null;

  let activeId: number | null = null;
  /** The element we re-targeted the pointer to, or null while we hold no capture. */
  let captureEl: HTMLElement | null = null;
  let owner: Owner = 'none';
  let contentEligible = false;
  let dragging = false;
  let gestureActive = false;
  let swallowClickUntil = 0;
  let startY = 0;
  let startX = 0;
  let startTranslate = 0;
  const samples: Sample[] = [];

  let containerH = 1;
  let snaps: BottomSheetSnap[] = [];
  let stepIndex = 0;
  let yMin = 1;
  let yMax = 1;
  let chromeH = 0;
  let intrinsicH = 0;
  let pendingY = 1;
  let rafId = 0;

  let anims: Animation[] = [];
  let animating = false;
  let committing = false;
  let visuallyOpen = false;

  let scrollLocked = false;
  let lockedScrollTop = 0;
  let desiredScrollTop = 0;
  let lastScrollerHeight = -1;
  let suppressObserver = false;
  let handoffAnchorY = 0;
  let handoffScroll = 0;

  let cfg: BottomSheetEngineConfig = options.getConfig();
  let reduceMotion = false;
  let motionQuery: MediaQueryList | null = null;
  let rootObserver: ResizeObserver | null = null;
  let contentObserver: ResizeObserver | null = null;

  // -------------------------------------------------------------------------
  // Element resolution
  // -------------------------------------------------------------------------

  function resolveElements(): void {
    sheetEl = options.getPart('sheet');
    scrollerEl = options.getPart('scroll');
    contentEl = options.getPart('content');
    grabEl = options.getPart('grab');
    scrimEl = options.getPart('scrim');
  }

  // -------------------------------------------------------------------------
  // Measurement and snap resolution
  // -------------------------------------------------------------------------

  /** One layout-read batch. Never called from pointermove or writeFrame. */
  function measure(): void {
    const root = rootEl;
    if (root === null) return;
    cfg = options.getConfig();
    resolveElements();

    containerH = Math.round(root.getBoundingClientRect().height) || 1;
    chromeH =
      (grabEl?.offsetHeight ?? 0) +
      (options.getPart('header')?.offsetHeight ?? 0) +
      (options.getPart('footer')?.offsetHeight ?? 0);
    // Do not use scrollHeight: it is floored at the scroller height and would make a `content`
    // snap lock itself to the current detent. The content box also includes safe-area padding.
    intrinsicH = contentEl === null ? 0 : contentEl.getBoundingClientRect().height + chromeH;

    const wanted = snaps[stepIndex]?.name ?? options.getStep();
    const resolved: BottomSheetSnap[] = [];
    for (const point of cfg.snapPoints) {
      const height = resolveHeight(point.height);
      if (height !== null) resolved.push({ name: point.name, height, y: containerH - height });
    }
    resolved.sort((a, b) => a.height - b.height);

    const deduped: BottomSheetSnap[] = [];
    for (const snap of resolved) {
      const last = deduped.length === 0 ? undefined : deduped[deduped.length - 1];
      if (last !== undefined && snap.height - last.height <= 1) continue;
      deduped.push(snap);
    }
    snaps = deduped;

    if (snaps.length === 0) {
      if (import.meta.env.DEV) {
        console.warn('[BottomSheet] no usable snapPoints; the sheet will stay closed.');
      }
      yMin = containerH;
      yMax = containerH;
      stepIndex = 0;
      return;
    }

    // Re-key by name: a content snap may change rank when the content or viewport changes.
    const found = wanted === undefined ? -1 : snaps.findIndex((snap) => snap.name === wanted);
    stepIndex = found >= 0 ? found : clamp(stepIndex, 0, snaps.length - 1);
    yMax = snaps[0]?.y ?? containerH;
    yMin = snaps[snaps.length - 1]?.y ?? containerH;
  }

  function resolveHeight(value: BottomSheetHeight): number | null {
    let px: number;
    if (value === 'content') {
      px = intrinsicH;
    } else if (typeof value === 'number') {
      // 1 means full height, not 1px; a 1px sheet is not a useful detent.
      px = value > 0 && value <= 1 ? value * containerH : value;
    } else if (value.endsWith('%')) {
      px = (Number.parseFloat(value) / 100) * containerH;
    } else {
      px = Number.parseFloat(value);
    }
    if (!Number.isFinite(px)) {
      if (import.meta.env.DEV) console.warn(`[BottomSheet] unusable snap height: ${String(value)}`);
      return null;
    }
    const maximum = Math.max(MIN_SHEET_HEIGHT, Math.round(containerH * cfg.maxHeightFraction));
    return clamp(Math.round(px), MIN_SHEET_HEIGHT, maximum);
  }

  function currentSnap(): BottomSheetSnap | undefined {
    return snaps[stepIndex];
  }

  // -------------------------------------------------------------------------
  // Hot path: inline compositor-property writes only
  // -------------------------------------------------------------------------

  function openFractionAt(y: number): number {
    const span = containerH - yMin;
    return span <= 0 ? (y < containerH ? 1 : 0) : clamp((containerH - y) / span, 0, 1);
  }

  function scrimOpacityAt(y: number): number {
    const span = containerH - yMax;
    if (span <= 0) return y < containerH ? cfg.scrimOpacity : 0;
    return clamp((containerH - y) / span, 0, 1) * cfg.scrimOpacity;
  }

  function writeFrame(): void {
    rafId = 0;
    const y = pendingY;
    if (sheetEl !== null) sheetEl.style.transform = `translate3d(0, ${y}px, 0)`;
    if (scrimEl !== null) scrimEl.style.opacity = `${scrimOpacityAt(y)}`;
    cfg.progressFn?.(y, containerH - y, openFractionAt(y));
  }

  function schedule(y: number): void {
    pendingY = y;
    if (rafId === 0) rafId = requestAnimationFrame(writeFrame);
  }

  function cancelRaf(): void {
    if (rafId === 0) return;
    cancelAnimationFrame(rafId);
    rafId = 0;
  }

  // -------------------------------------------------------------------------
  // Rubber band
  // -------------------------------------------------------------------------

  function rubberBand(overshoot: number, limit: number): number {
    return limit <= 0 ? 0 : (overshoot * limit) / (overshoot + limit);
  }

  function applyRubberBand(y: number): number {
    if (y < yMin) return yMin - rubberBand(yMin - y, cfg.overscrollTop);
    if (y <= yMax) return y;
    // Dismissal is real travel and tracks 1:1. An impossible lower detent resists instead.
    if (cfg.dismissible) return Math.min(y, containerH);
    return yMax + rubberBand(y - yMax, cfg.overscrollBottom);
  }

  // -------------------------------------------------------------------------
  // Park and settle-time layout
  // -------------------------------------------------------------------------

  function setRootAccess(open: boolean): void {
    const root = rootEl;
    const sheet = sheetEl;
    if (root === null || sheet === null) return;
    root.style.visibility = open ? '' : 'hidden';
    if (open) {
      root.removeAttribute('inert');
      sheet.removeAttribute('aria-hidden');
      sheet.removeAttribute('inert');
      sheet.style.pointerEvents = '';
    } else {
      root.setAttribute('inert', '');
      sheet.setAttribute('aria-hidden', 'true');
      sheet.setAttribute('inert', '');
      sheet.style.pointerEvents = 'none';
    }
  }

  /** The only per-step layout write; never called from pointermove. */
  function applyStepStyles(index: number): void {
    const snap = snaps[index];
    const scroller = scrollerEl;
    if (snap === undefined || scroller === null) return;
    const height = Math.max(0, snap.height - chromeH);
    if (height !== lastScrollerHeight) {
      if (height < lastScrollerHeight) desiredScrollTop = scroller.scrollTop;
      suppressObserver = true;
      scroller.style.height = `${height}px`;
      lastScrollerHeight = height;
      if (height > 0 && scroller.scrollTop !== desiredScrollTop) {
        scroller.scrollTop = desiredScrollTop;
      }
      requestAnimationFrame(() => {
        suppressObserver = false;
      });
    }

    // Derive overflow from the cached content measurement. Reading scrollHeight after the height
    // write would force a synchronous layout on every settle.
    const overflows = intrinsicH - chromeH - height > 1;
    scroller.style.overflowY = overflows ? 'auto' : 'hidden';
    // touch-action affects the next gesture only because browsers latch it at touchstart.
    scroller.style.touchAction = overflows ? 'pan-y' : 'none';
  }

  function growScrollerForDrag(): void {
    const tallest = snaps[snaps.length - 1];
    const scroller = scrollerEl;
    if (tallest === undefined || scroller === null) return;
    const height = Math.max(0, tallest.height - chromeH);
    if (height <= lastScrollerHeight) return;
    suppressObserver = true;
    scroller.style.height = `${height}px`;
    lastScrollerHeight = height;
    requestAnimationFrame(() => {
      suppressObserver = false;
    });
  }

  function park(): void {
    measure();
    const open = options.isOpen() && snaps.length > 0;
    const snap = currentSnap();
    pendingY = open && snap !== undefined ? snap.y : containerH;
    writeFrame();
    visuallyOpen = open;
    setRootAccess(open);
    unlockScroller();
    applyStepStyles(stepIndex);
    clearWillChange();
  }

  function clearWillChange(): void {
    if (sheetEl !== null) sheetEl.style.willChange = '';
    if (scrimEl !== null) scrimEl.style.willChange = '';
  }

  // -------------------------------------------------------------------------
  // Release, settle and in-flight adoption
  // -------------------------------------------------------------------------

  function springSpec(): {
    stiffness: number;
    damping: number;
    mass: number;
    maxDuration: number;
  } {
    return {
      stiffness: cfg.stiffness,
      damping: cfg.damping,
      mass: cfg.mass,
      maxDuration: cfg.maxDuration,
    };
  }

  async function settle(target: SnapTarget, to: number): Promise<void> {
    cancelRaf();
    pendingY = to;
    writeFrame();
    for (const anim of anims) anim.cancel();
    anims = [];

    const dismissed = target.kind === 'dismiss';
    if (dismissed && options.isOpen()) {
      committing = true;
      options.onDismiss();
      await nextTick();
      committing = false;
    }

    if (dismissed) {
      visuallyOpen = false;
      setRootAccess(false);
      unlockScroller();
    } else {
      visuallyOpen = true;
      setRootAccess(true);
      unlockScroller();
      // Re-measure before writing this step's layout. A step is committed at the START of the
      // release so its named slot is visible during the spring, which means intrinsicH still
      // describes the PREVIOUS step's content by the time we get here. Deriving `overflows` from
      // that stale value strands a taller step with overflow:hidden and touch-action:none - its
      // content cannot be scrolled at all until some unrelated event forces another measure.
      // This is a read after the writeFrame() above, so it costs one forced layout; it happens
      // once per gesture at the very end, never on the drag path.
      measure();
      pendingY = currentSnap()?.y ?? to;
      writeFrame();
      applyStepStyles(stepIndex);
    }
    clearWillChange();
    animating = false;

    if (dragging) {
      dragging = false;
      options.onDraggingChange(false);
    }
    if (gestureActive) {
      gestureActive = false;
      options.onGestureEnd({ step: currentSnap()?.name ?? '', dismissed });
    }
  }

  function release(target: SnapTarget, from: number, velocityY: number): Promise<void> {
    cancelRaf();
    pendingY = from;
    animating = true;
    const to = target.kind === 'dismiss' ? containerH : (snaps[target.index]?.y ?? containerH);

    // Commit a step at release start so its named slot is visible during the spring. Dismissal
    // waits until settle so Vue cannot remove the sheet while it is still on-screen.
    if (target.kind === 'snap' && target.index !== stepIndex) {
      stepIndex = target.index;
      const snap = snaps[stepIndex];
      if (snap !== undefined) {
        committing = true;
        options.onStepCommit(snap.name, stepIndex);
        void nextTick(() => {
          committing = false;
        });
      }
    }

    const sheet = sheetEl;
    const distance = to - from;
    if (sheet === null || !sheet.isConnected || Math.abs(distance) < 0.5 || reduceMotion) {
      return settle(target, to);
    }

    const { easing, duration, samples: curve } = springEasing(springSpec(), -velocityY / distance);
    const timing: KeyframeAnimationOptions = { duration, easing, fill: 'forwards' };
    const batch: Animation[] = [
      sheet.animate(
        [{ transform: `translate3d(0,${from}px,0)` }, { transform: `translate3d(0,${to}px,0)` }],
        timing,
      ),
    ];
    if (scrimEl !== null) {
      // Opacity is a clamped function of y, so bake the sampled composition rather than applying
      // the sheet easing a second time and fading at the wrong instant.
      const frames = curve.map((progress) => ({
        opacity: `${scrimOpacityAt(from + distance * progress)}`,
      }));
      batch.push(scrimEl.animate(frames, { duration, easing: 'linear', fill: 'forwards' }));
    }
    anims = batch;

    return new Promise<void>((resolve) => {
      void Promise.allSettled(batch.map((anim) => anim.finished)).then(() => {
        // A caught or superseded batch must never settle the state owned by a newer interaction.
        if (batch !== anims) {
          resolve();
          return;
        }
        void settle(target, to).then(resolve);
      });
    });
  }

  function adoptInFlight(pointerY: number): boolean {
    if (anims.length === 0 || sheetEl === null) return false;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(sheetEl).transform);
    pendingY = matrix.m42;
    cancelRaf();
    writeFrame();
    for (const anim of anims) anim.cancel();
    anims = [];
    startY = pointerY;
    startTranslate = pendingY;
    animating = false;
    return true;
  }

  // -------------------------------------------------------------------------
  // Velocity and snap selection
  // -------------------------------------------------------------------------

  function velocity(): number {
    const last = samples.length === 0 ? undefined : samples[samples.length - 1];
    if (last === undefined) return 0;
    let ref: Sample | undefined;
    for (const sample of samples) {
      if (last.t - sample.t <= SAMPLE_WINDOW) {
        ref = sample;
        break;
      }
    }
    if (ref === undefined) return 0;
    const span = last.t - ref.t;
    return span < MIN_SAMPLE_SPAN ? 0 : (last.y - ref.y) / span;
  }

  function pushSample(event: PointerEvent): void {
    samples.push({ y: event.clientY, t: event.timeStamp });
    if (samples.length > MAX_SAMPLES) samples.shift();
  }

  function nearestIndex(y: number): number {
    let best = 0;
    let distance = Number.POSITIVE_INFINITY;
    for (const [index, snap] of snaps.entries()) {
      const candidate = Math.abs(snap.y - y);
      if (candidate < distance) {
        distance = candidate;
        best = index;
      }
    }
    return best;
  }

  function pickTarget(y: number, v: number): SnapTarget {
    if (snaps.length === 0) return { kind: 'dismiss' };
    const decisive = Math.abs(v) >= cfg.velocityThreshold;

    if (cfg.dismissible) {
      const closeSpan = containerH - yMax;
      if (decisive && v > 0 && y >= yMax - 1) return { kind: 'dismiss' };
      if (!decisive && closeSpan > 0 && y - yMax > closeSpan * cfg.dismissRatio) {
        return { kind: 'dismiss' };
      }
    }

    if (!decisive) return { kind: 'snap', index: nearestIndex(y) };
    const projected = y + v * cfg.projectionMs;
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const [index, snap] of snaps.entries()) {
      if (v > 0 && snap.y < y - 1) continue;
      if (v < 0 && snap.y > y + 1) continue;
      const distance = Math.abs(snap.y - projected);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }
    if (best < 0) best = nearestIndex(y);
    if (cfg.dismissible && v > 0 && best === 0) {
      const closeSpan = containerH - yMax;
      if (projected > yMax + closeSpan * 0.5) return { kind: 'dismiss' };
    }
    return { kind: 'snap', index: best };
  }

  // -------------------------------------------------------------------------
  // Pointer handling and scroll handoff
  // -------------------------------------------------------------------------

  function beginDrag(): void {
    dragging = true;
    gestureActive = true;
    animating = false;
    if (cfg.blurOnDrag) blurTextEntry();
    if (sheetEl !== null) sheetEl.style.willChange = 'transform';
    if (scrimEl !== null) scrimEl.style.willChange = 'opacity';
    options.onDraggingChange(true);
    options.onGestureStart();
  }

  function addPointerListeners(): void {
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerCancel, { passive: true });
    window.addEventListener('lostpointercapture', onLostCapture, { passive: true });
    window.addEventListener('dragstart', onDragStart);
  }

  function removePointerListeners(): void {
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerCancel);
    window.removeEventListener('lostpointercapture', onLostCapture);
    window.removeEventListener('dragstart', onDragStart);
  }

  function capturePointer(pointerId: number): void {
    const sheet = sheetEl;
    if (sheet === null) return;
    try {
      sheet.setPointerCapture(pointerId);
      captureEl = sheet;
    } catch {
      // Capture can race pointerup; window listeners still make that survivable.
    }
  }

  function finishPointer(): void {
    const id = activeId;
    const captured = captureEl;
    activeId = null;
    captureEl = null;
    owner = 'none';
    contentEligible = false;
    samples.length = 0;
    removePointerListeners();
    if (id !== null && captured !== null && captured.hasPointerCapture(id)) {
      captured.releasePointerCapture(id);
    }
  }

  function onPointerDown(event: PointerEvent): void {
    swallowClickUntil = 0;
    if (rootEl === null || sheetEl === null || activeId !== null || !event.isPrimary) return;
    cfg = options.getConfig();
    if (cfg.disabled || !options.isOpen()) return;
    if (event.pointerType === 'mouse' && (!cfg.mouse || event.button !== 0)) return;

    // All layout reads occur before growScrollerForDrag(), the single pointerdown layout write.
    measure();
    if (snaps.length === 0) return;
    const target = event.target instanceof Node ? event.target : null;
    const onGrab = grabEl !== null && target !== null && grabEl.contains(target);
    const inScroller = scrollerEl !== null && target !== null && scrollerEl.contains(target);
    const canScroll = scrollerEl !== null && scrollerEl.scrollHeight - scrollerEl.clientHeight > 1;
    const atTop = scrollerEl === null || scrollerEl.scrollTop <= SCROLL_TOP_EPSILON;

    activeId = event.pointerId;
    startY = event.clientY;
    startX = event.clientX;
    startTranslate = pendingY;
    samples.length = 0;
    pushSample(event);
    addPointerListeners();

    if (adoptInFlight(event.clientY)) {
      owner = 'sheet';
      contentEligible = false;
      growScrollerForDrag();
      lockScroller();
      capturePointer(event.pointerId);
      beginDrag();
      return;
    }

    if (onGrab || !inScroller || !canScroll) {
      owner = 'pending';
      contentEligible = false;
    } else if (!atTop) {
      owner = 'content';
      finishPointer();
      return;
    } else {
      owner = 'pending';
      contentEligible = true;
    }
    growScrollerForDrag();
  }

  function onPointerMove(event: PointerEvent): void {
    if (event.pointerId !== activeId) return;
    const dy = event.clientY - startY;
    const dx = event.clientX - startX;

    if (owner === 'pending') {
      if (Math.abs(dx) > cfg.lockThreshold && Math.abs(dx) > Math.abs(dy)) {
        abort();
        return;
      }
      if (Math.abs(dy) <= cfg.lockThreshold) {
        pushSample(event);
        return;
      }
      if (dy < 0 && contentEligible && stepIndex === snaps.length - 1) {
        owner = 'content';
        finishPointer();
        return;
      }
      owner = 'sheet';
      lockScroller();
      startY += dy > 0 ? cfg.lockThreshold : -cfg.lockThreshold;
      capturePointer(event.pointerId);
      beginDrag();
      pushSample(event);
      return;
    }

    if (owner === 'sheet') {
      pushSample(event);
      const rawY = startTranslate + (event.clientY - startY);
      if (contentEligible && rawY <= yMin) {
        owner = 'handoff';
        handoffAnchorY = event.clientY;
        handoffScroll = scrollerEl?.scrollTop ?? 0;
        schedule(yMin);
        return;
      }
      schedule(applyRubberBand(rawY));
      return;
    }

    if (owner === 'handoff') {
      const scroller = scrollerEl;
      if (scroller === null) return;
      const wanted = handoffScroll + (handoffAnchorY - event.clientY);
      if (wanted <= 0) {
        owner = 'sheet';
        handoffScroll = 0;
        scroller.scrollTop = 0;
        startY = handoffAnchorY - (yMin - startTranslate);
        pushSample(event);
        schedule(applyRubberBand(startTranslate + (event.clientY - startY)));
        return;
      }
      scroller.scrollTop = wanted;
      // This is now the intended resting position, not the pre-lock value. Preserve it when the
      // sheet settles instead of treating the handoff scroll as overflow-lock clamping.
      lockedScrollTop = scroller.scrollTop;
      samples.length = 0;
    }
  }

  function onPointerUp(event: PointerEvent): void {
    if (event.pointerId !== activeId) return;
    if (owner !== 'sheet' && owner !== 'handoff') {
      finishPointer();
      return;
    }
    if (owner === 'sheet') pushSample(event);
    const v = velocity();
    const from = pendingY;
    const target = pickTarget(from, v);
    swallowClickUntil = event.timeStamp + SWALLOW_CLICK_WINDOW;
    finishPointer();
    void release(target, from, v);
  }

  function onPointerCancel(event: PointerEvent): void {
    if (event.pointerId === activeId) abort();
  }

  function onLostCapture(event: PointerEvent): void {
    if (event.pointerId !== activeId) return;
    // Touch and pen give the pointerdown target (the grab handle, a list row) IMPLICIT capture.
    // Re-targeting the pointer to the sheet fires lostpointercapture at that descendant and it
    // bubbles to this window listener: our own handover, not a loss. Only the element we captured
    // to can actually lose the pointer.
    if (event.target !== captureEl) return;
    abort();
  }

  function onDragStart(event: Event): void {
    if (dragging) event.preventDefault();
  }

  function abort(): void {
    if (activeId === null) return;
    const wasDragging = dragging;
    const from = pendingY;
    finishPointer();
    if (wasDragging) void release({ kind: 'snap', index: stepIndex }, from, 0);
    else applyStepStyles(stepIndex);
  }

  function abortToRest(): void {
    const wasActive = dragging || animating;
    finishPointer();
    cancelRaf();
    for (const anim of anims) anim.cancel();
    anims = [];
    unlockScroller();
    animating = false;
    park();
    if (dragging) {
      dragging = false;
      options.onDraggingChange(false);
    }
    if (wasActive && gestureActive) {
      gestureActive = false;
      options.onGestureEnd({ step: currentSnap()?.name ?? '', dismissed: false });
    }
  }

  function onClickCapture(event: MouseEvent): void {
    if (event.timeStamp > swallowClickUntil) return;
    swallowClickUntil = 0;
    event.preventDefault();
    event.stopPropagation();
  }

  function lockScroller(): void {
    const scroller = scrollerEl;
    if (scroller === null || scrollLocked) return;
    lockedScrollTop = scroller.scrollTop;
    scroller.style.overflowY = 'hidden';
    scrollLocked = true;
  }

  function unlockScroller(): void {
    const scroller = scrollerEl;
    if (scroller === null || !scrollLocked) return;
    scrollLocked = false;
    scroller.style.overflowY = '';
    if (scroller.scrollTop !== lockedScrollTop) scroller.scrollTop = lockedScrollTop;
  }

  function onScrollerScroll(): void {
    if (scrollerEl !== null && !scrollLocked) desiredScrollTop = scrollerEl.scrollTop;
  }

  // -------------------------------------------------------------------------
  // Programmatic transitions
  // -------------------------------------------------------------------------

  function prepareOpen(): void {
    setRootAccess(true);
    visuallyOpen = true;
    growScrollerForDrag();
    if (sheetEl !== null) sheetEl.style.willChange = 'transform';
    if (scrimEl !== null) scrimEl.style.willChange = 'opacity';
  }

  function indexFor(name: string | undefined): number {
    if (name !== undefined) {
      const found = snaps.findIndex((snap) => snap.name === name);
      if (found >= 0) return found;
    }
    return clamp(stepIndex, 0, Math.max(0, snaps.length - 1));
  }

  async function openTo(name?: string): Promise<void> {
    if (rootEl === null || activeId !== null) return;
    if (animating) abortToRest();
    measure();
    if (snaps.length === 0) return;
    const index = indexFor(name ?? options.getStep());
    const from = visuallyOpen ? pendingY : containerH;
    prepareOpen();
    await release({ kind: 'snap', index }, from, 0);
  }

  async function close(): Promise<void> {
    if (rootEl === null || activeId !== null || !visuallyOpen) return;
    if (animating) abortToRest();
    measure();
    await release({ kind: 'dismiss' }, pendingY, 0);
  }

  async function snapTo(name: string): Promise<boolean> {
    if (rootEl === null || activeId !== null) return false;
    if (animating) abortToRest();
    measure();
    const index = snaps.findIndex((snap) => snap.name === name);
    if (index < 0) return false;
    if (!visuallyOpen) {
      await openTo(name);
      return true;
    }
    prepareOpen();
    await release({ kind: 'snap', index }, pendingY, 0);
    return true;
  }

  function stepBy(delta: number): Promise<boolean> {
    const target = clamp(stepIndex + delta, 0, Math.max(0, snaps.length - 1));
    const snap = snaps[target];
    return snap === undefined || target === stepIndex ? Promise.resolve(false) : snapTo(snap.name);
  }

  function onModelChange(): void {
    if (committing || rootEl === null) return;
    if (activeId !== null || dragging) {
      abortToRest();
      return;
    }
    if (animating) abortToRest();

    if (!options.isOpen()) {
      if (visuallyOpen) void close();
      else park();
      return;
    }

    const wanted = options.getStep();
    if (!visuallyOpen) {
      void openTo(wanted);
      return;
    }
    if (wanted !== undefined && wanted !== currentSnap()?.name) void snapTo(wanted);
    else park();
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  function onMotionChange(event: MediaQueryListEvent): void {
    reduceMotion = event.matches;
  }

  function handleObservedResize(): void {
    if (suppressObserver) return;
    if (activeId !== null || animating) abortToRest();
    else park();
  }

  function mount(root: HTMLElement): void {
    rootEl = root;
    cfg = options.getConfig();
    resolveElements();
    sheetEl?.addEventListener('pointerdown', onPointerDown, { passive: true });
    root.addEventListener('click', onClickCapture, { capture: true });
    scrollerEl?.addEventListener('scroll', onScrollerScroll, { passive: true });

    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reduceMotion = motionQuery.matches;
    motionQuery.addEventListener('change', onMotionChange);

    rootObserver = new ResizeObserver(handleObservedResize);
    rootObserver.observe(root);
    if (contentEl !== null && cfg.snapPoints.some((point) => point.height === 'content')) {
      contentObserver = new ResizeObserver(handleObservedResize);
      contentObserver.observe(contentEl);
    }

    // Always begin parked closed. onModelChange() opens after the mounted/Teleported DOM is ready.
    measure();
    pendingY = containerH;
    writeFrame();
    applyStepStyles(stepIndex);
    visuallyOpen = false;
    setRootAccess(false);
  }

  function destroy(): void {
    finishPointer();
    cancelRaf();
    for (const anim of anims) anim.cancel();
    anims = [];
    unlockScroller();
    rootObserver?.disconnect();
    rootObserver = null;
    contentObserver?.disconnect();
    contentObserver = null;
    motionQuery?.removeEventListener('change', onMotionChange);
    motionQuery = null;
    sheetEl?.removeEventListener('pointerdown', onPointerDown);
    scrollerEl?.removeEventListener('scroll', onScrollerScroll);
    rootEl?.removeEventListener('click', onClickCapture, { capture: true });
    rootEl = null;
    sheetEl = null;
    scrollerEl = null;
    contentEl = null;
    grabEl = null;
    scrimEl = null;
  }

  function remeasure(): void {
    if (activeId !== null || animating) abortToRest();
    else park();
  }

  return {
    mount,
    destroy,
    park,
    remeasure,
    onModelChange,
    openTo,
    close,
    snapTo,
    stepBy,
    isDragging: () => dragging,
    isAnimating: () => animating,
    getStepIndex: () => stepIndex,
    getStepName: () => currentSnap()?.name,
    getSnapHeights: () => snaps.map((snap) => snap.height),
  };
}
