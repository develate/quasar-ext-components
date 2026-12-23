import { nextTick } from 'vue';
import type {
  PopGestureEngine,
  PopGestureEngineConfig,
  PopGestureEngineOptions,
  PopGestureKey,
} from './types';

interface Sample {
  x: number;
  t: number;
}

/** Velocity is measured over at most this many ms of pointer history. */
const SAMPLE_WINDOW = 100;
/** Floor the sample span to damp timestamp noise without discarding very fast swipes. */
const MIN_SAMPLE_SPAN = 8;
const MAX_SAMPLES = 6;
const SCROLL_MEMORY_LIMIT = 64;
/** px/ms floor so a slow release still finishes in reasonable time. */
const MIN_RELEASE_SPEED = 0.6;
const MIN_RELEASE_DURATION = 120;
/** How long after a drag a click is still considered part of that drag. */
const SWALLOW_CLICK_WINDOW = 400;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function childOf(panel: HTMLElement, part: string): HTMLElement | null {
  // `:scope >` matters: a nested PopGesture inside the slot has parts with the same attributes.
  return panel.querySelector<HTMLElement>(`:scope > [data-pg-${part}]`);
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
 * Called from beginDrag(), never from pointerdown: until the axis has locked the gesture may still
 * turn out to be a scroll or a tap, and blurring on every touch would make the keyboard flicker.
 */
function blurTextEntry(): void {
  const element = deepActiveElement();
  if (isTextEntry(element)) element.blur();
}

/**
 * The pixel half of PopGesture.
 *
 * Everything here is plain module-scope-style state in a closure: no refs, no computeds, no
 * reactive reads during a drag. The only channel back into Vue is the small set of callbacks in
 * `options`, and those fire at most twice per gesture (plus once on commit).
 */
export function usePopGestureEngine(options: PopGestureEngineOptions): PopGestureEngine {
  let rootEl: HTMLElement | null = null;

  // --- pointer state -------------------------------------------------------
  let activeId: number | null = null;
  /** The element we re-targeted the pointer to, or null while we hold no capture. */
  let captureEl: HTMLElement | null = null;
  let axis: 'none' | 'x' = 'none';
  let dragging = false;
  let gestureActive = false;
  /** Deadline (event timeStamp) until which a click is treated as the tail of a drag. */
  let swallowClickUntil = 0;
  let startX = 0;
  let startY = 0;
  const samples: Sample[] = [];

  // --- geometry / frame state ----------------------------------------------
  let width = 1;
  let dirSign: 1 | -1 = 1;
  let pendingProgress = 0;
  let rafId = 0;
  let topEl: HTMLElement | null = null;
  let underEl: HTMLElement | null = null;
  let dimEl: HTMLElement | null = null;

  // --- scroll lock ----------------------------------------------------------
  let lockedScroller: HTMLElement | null = null;
  let lockedScrollTop = 0;

  // --- animation state ------------------------------------------------------
  let anims: Animation[] = [];
  let animating = false;
  let committing = false;

  let cfg: PopGestureEngineConfig = options.getConfig();
  let reduceMotion = false;
  let motionQuery: MediaQueryList | null = null;
  let resizeObserver: ResizeObserver | null = null;

  const scrollMemory = new Map<PopGestureKey, number>();

  // -------------------------------------------------------------------------
  // Element resolution
  // -------------------------------------------------------------------------

  function resolveElements(keys: PopGestureKey[]): void {
    const n = keys.length;
    const topKey = n >= 1 ? keys[n - 1] : undefined;
    const underKey = n >= 2 ? keys[n - 2] : undefined;
    topEl = topKey === undefined ? null : options.getPanel(topKey);
    underEl = underKey === undefined ? null : options.getPanel(underKey);
    dimEl = underEl === null ? null : childOf(underEl, 'dim');
  }

  function scrollerOf(panel: HTMLElement | null): HTMLElement | null {
    return panel === null ? null : childOf(panel, 'scroll');
  }

  // -------------------------------------------------------------------------
  // Scroll memory (layer 2 - survives unmount/remount of a step)
  // -------------------------------------------------------------------------

  function rememberScroll(key: PopGestureKey, scroller: HTMLElement | null): void {
    if (scroller === null) return;
    const top = scroller.scrollTop;
    // delete + set keeps Map insertion order == recency, which makes the cap an LRU eviction.
    scrollMemory.delete(key);
    scrollMemory.set(key, top);
    while (scrollMemory.size > SCROLL_MEMORY_LIMIT) {
      const oldest = scrollMemory.keys().next();
      if (oldest.done === true) break;
      scrollMemory.delete(oldest.value);
    }
  }

  function rememberTopScroll(keys: PopGestureKey[]): void {
    const topKey = keys.length >= 1 ? keys[keys.length - 1] : undefined;
    if (topKey === undefined) return;
    rememberScroll(topKey, scrollerOf(options.getPanel(topKey)));
  }

  function restoreScroll(key: PopGestureKey, scroller: HTMLElement): void {
    const want = scrollMemory.get(key);
    if (want === undefined || want === 0) return;
    scroller.scrollTop = want;
    if (scroller.scrollTop !== want) {
      // Content that had not laid out yet. Exactly one retry: async content is the consumer's job.
      requestAnimationFrame(() => {
        if (scroller.isConnected) scroller.scrollTop = want;
      });
    }
  }

  function clearScrollMemory(key?: PopGestureKey): void {
    if (key === undefined) scrollMemory.clear();
    else scrollMemory.delete(key);
  }

  // -------------------------------------------------------------------------
  // The hot path: three style writes, no reads, no Vue
  // -------------------------------------------------------------------------

  function topTransform(progress: number): string {
    return `translate3d(${dirSign * progress * width}px, 0, 0)`;
  }

  function underTransform(progress: number, parallax: number): string {
    return `translate3d(${dirSign * (progress - 1) * parallax * width}px, 0, 0)`;
  }

  function writeFrame(): void {
    rafId = 0;
    const progress = pendingProgress;
    const parallax = reduceMotion ? 0 : cfg.parallax;
    if (topEl !== null) topEl.style.transform = topTransform(progress);
    if (underEl !== null) underEl.style.transform = underTransform(progress, parallax);
    if (dimEl !== null) dimEl.style.opacity = `${(1 - progress) * cfg.dimOpacity}`;
    cfg.progressFn?.(progress);
  }

  function schedule(progress: number): void {
    pendingProgress = progress;
    // rAF coalesces the 2-4 pointermoves a 120 Hz digitizer emits per display frame into one write.
    if (rafId === 0) rafId = requestAnimationFrame(writeFrame);
  }

  function cancelRaf(): void {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  // -------------------------------------------------------------------------
  // park(): the rest state of every panel
  // -------------------------------------------------------------------------

  /**
   * Rest transforms are written in `%` (self-relative, so a resize cannot drift them) while the
   * drag writes `px` against a cached width for sub-pixel precision. park() reconciles after every
   * interaction, so mixing the two units is safe.
   */
  function park(): void {
    cfg = options.getConfig();
    dirSign = options.isRtl() ? -1 : 1;
    const keys = options.getKeys();
    const n = keys.length;
    const parallax = reduceMotion ? 0 : cfg.parallax;
    const restTransform = `translate3d(${-dirSign * parallax * 100}%, 0, 0)`;

    for (const [index, key] of keys.entries()) {
      const panel = options.getPanel(key);
      if (panel === null || !panel.isConnected) continue;
      const isTop = index === n - 1;

      panel.style.zIndex = `${index + 1}`;
      panel.style.transform = isTop ? 'translate3d(0, 0, 0)' : restTransform;
      // Keep layout (and therefore scrollTop) alive: never display:none, never content-visibility.
      panel.style.visibility = index < n - 2 ? 'hidden' : '';
      panel.style.pointerEvents = isTop ? '' : 'none';
      panel.style.willChange = '';

      if (isTop) {
        panel.removeAttribute('aria-hidden');
        panel.removeAttribute('inert');
      } else {
        panel.setAttribute('aria-hidden', 'true');
        panel.setAttribute('inert', '');
      }

      const dim = childOf(panel, 'dim');
      if (dim !== null) {
        dim.style.opacity = isTop ? '0' : `${cfg.dimOpacity}`;
        dim.style.willChange = '';
      }
      const shadow = childOf(panel, 'shadow');
      if (shadow !== null) shadow.style.opacity = isTop ? '1' : '0';
    }
  }

  // -------------------------------------------------------------------------
  // Scroll lock (layer 1 - holds for the duration of one pop gesture)
  // -------------------------------------------------------------------------

  /**
   * Freeze the dragged panel's scroller for the rest of the gesture.
   *
   * Once the axis has locked to x, the pop owns the finger: content that keeps scrolling under it
   * reads as two gestures fighting. `touch-action` cannot do this - browsers latch it at touchstart,
   * so narrowing `pan-y` to `none` mid-gesture is ignored until the next one. `overflow: hidden`
   * applies immediately and also stops a vertical scroll the compositor has already begun.
   *
   * Only the top panel is locked: every panel below it is `pointer-events: none` from park(), so it
   * cannot become a scroll target. A consumer-supplied scroller (`scroller: false`) is not ours to
   * find and stays live.
   */
  function lockScroll(): void {
    if (lockedScroller !== null) return;
    const scroller = scrollerOf(topEl);
    if (scroller === null) return;
    lockedScroller = scroller;
    lockedScrollTop = scroller.scrollTop;
    scroller.style.overflowY = 'hidden';
  }

  function unlockScroll(): void {
    const scroller = lockedScroller;
    if (scroller === null) return;
    lockedScroller = null;
    scroller.style.overflowY = '';
    // A non-scrollable box may clamp scrollTop; restore it before anyone reads it as scroll memory.
    if (scroller.scrollTop !== lockedScrollTop) scroller.scrollTop = lockedScrollTop;
  }

  function clearWillChange(): void {
    if (topEl !== null) topEl.style.willChange = '';
    if (underEl !== null) underEl.style.willChange = '';
    if (dimEl !== null) dimEl.style.willChange = '';
  }

  // -------------------------------------------------------------------------
  // Release animation (Web Animations API -> runs on the compositor)
  // -------------------------------------------------------------------------

  async function settle(commit: boolean, to: number): Promise<void> {
    cancelRaf();
    // Write the final inline styles FIRST, then cancel: in the same task the browser sees a
    // replacement, not a removal followed by a replacement, so there is no flash.
    pendingProgress = to;
    writeFrame();
    for (const anim of anims) anim.cancel();
    anims = [];
    // Before rememberTopScroll: reading scrollTop off a still-locked scroller could persist a
    // clamped value and silently wipe the panel's remembered position.
    unlockScroll();

    if (commit) {
      const keys = options.getKeys();
      rememberTopScroll(keys);
      committing = true;
      options.onCommitPop();
      // Vue flushes in a microtask, so the unmount, the re-park and the will-change teardown all
      // land in the same frame as the animation's last one. setTimeout(0) here would yield to
      // paint and show one frame of torn state.
      await nextTick();
      committing = false;
    }

    park();
    clearWillChange();
    animating = false;
    if (dragging) {
      dragging = false;
      options.onDraggingChange(false);
    }
    if (gestureActive) {
      gestureActive = false;
      options.onGestureEnd(commit);
    }
  }

  function release(commit: boolean, from: number, to: number, velocity: number): Promise<void> {
    cancelRaf();
    pendingProgress = from;
    animating = true;

    if (topEl === null || !topEl.isConnected) return settle(commit, to);

    const distance = Math.abs(to - from) * width;
    const speed = Math.max(Math.abs(velocity), MIN_RELEASE_SPEED);
    const duration = reduceMotion
      ? 0
      : Math.min(cfg.duration, Math.max(MIN_RELEASE_DURATION, distance / speed));
    if (duration <= 0) return settle(commit, to);

    const parallax = reduceMotion ? 0 : cfg.parallax;
    const timing: KeyframeAnimationOptions = { duration, easing: cfg.easing, fill: 'forwards' };
    // Only transform/opacity, so the fling is handed to the compositor and keeps running smoothly
    // even if the main thread is busy re-rendering.
    const batch: Animation[] = [
      topEl.animate([{ transform: topTransform(from) }, { transform: topTransform(to) }], timing),
    ];
    if (underEl !== null) {
      batch.push(
        underEl.animate(
          [
            { transform: underTransform(from, parallax) },
            { transform: underTransform(to, parallax) },
          ],
          timing,
        ),
      );
    }
    if (dimEl !== null) {
      batch.push(
        dimEl.animate(
          [
            { opacity: `${(1 - from) * cfg.dimOpacity}` },
            { opacity: `${(1 - to) * cfg.dimOpacity}` },
          ],
          timing,
        ),
      );
    }
    anims = batch;

    return new Promise<void>((resolve) => {
      // allSettled, because `finished` rejects with AbortError whenever the user catches a moving
      // panel or a newer gesture cancels this batch.
      void Promise.allSettled(batch.map((anim) => anim.finished)).then(() => {
        // Identity check: a stale batch must not settle state that a newer gesture now owns.
        if (batch !== anims) {
          resolve();
          return;
        }
        void settle(commit, to).then(resolve);
      });
    });
  }

  /**
   * Freeze a running release exactly where it is and hand it to the finger.
   *
   * Costs one forced style recalc, once, at pointerdown - never during the drag. This is the
   * single thing that most distinguishes a real iOS feel from an imitation.
   */
  function adoptInFlight(pointerX: number): boolean {
    if (anims.length === 0 || topEl === null) return false;
    const matrix = new DOMMatrixReadOnly(getComputedStyle(topEl).transform);
    const currentPx = matrix.m41;
    pendingProgress = clamp((currentPx * dirSign) / width, 0, 1);
    // Freeze the live position into the inline styles BEFORE cancelling. Cancelling first would
    // drop the panel back to whatever the last drag frame wrote - a visible snap backwards.
    cancelRaf();
    writeFrame();
    for (const anim of anims) anim.cancel();
    anims = [];
    // Rebase so the panel does not snap on the first move: we want (x - startX) === currentPx.
    startX = pointerX - currentPx;
    animating = false;
    return true;
  }

  // -------------------------------------------------------------------------
  // Velocity
  // -------------------------------------------------------------------------

  function velocity(): number {
    const last = samples.length >= 1 ? samples[samples.length - 1] : undefined;
    if (last === undefined) return 0;
    let ref: Sample | undefined;
    for (const sample of samples) {
      if (last.t - sample.t <= SAMPLE_WINDOW) {
        ref = sample;
        break;
      }
    }
    if (ref === undefined) return 0;
    const span = Math.max(last.t - ref.t, MIN_SAMPLE_SPAN);
    return ((last.x - ref.x) * dirSign) / span;
  }

  function pushSample(event: PointerEvent): void {
    samples.push({ x: event.clientX, t: event.timeStamp });
    if (samples.length > MAX_SAMPLES) samples.shift();
  }

  // -------------------------------------------------------------------------
  // Pointer handling
  // -------------------------------------------------------------------------

  function beginDrag(): void {
    dragging = true;
    gestureActive = true;
    animating = false;
    if (cfg.blurOnDrag) blurTextEntry();
    lockScroll();
    if (topEl !== null) topEl.style.willChange = 'transform';
    if (underEl !== null) underEl.style.willChange = 'transform';
    if (dimEl !== null) dimEl.style.willChange = 'opacity';
    options.onDraggingChange(true);
    options.onGestureStart();
  }

  function addPointerListeners(): void {
    // window, not the root: a mouse pointer can leave the root before the axis lock happens.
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

  /** Capture can throw when the pointer is no longer active (a race with pointerup, or a synthetic
   *  event). Losing the capture is survivable - the window listeners still deliver the moves. */
  function capturePointer(pointerId: number): void {
    const root = rootEl;
    if (root === null) return;
    try {
      root.setPointerCapture(pointerId);
      captureEl = root;
    } catch {
      // ignore
    }
  }

  function finishPointer(): void {
    if (activeId !== null && captureEl !== null && captureEl.hasPointerCapture(activeId)) {
      captureEl.releasePointerCapture(activeId);
    }
    captureEl = null;
    activeId = null;
    axis = 'none';
    samples.length = 0;
    removePointerListeners();
  }

  function onPointerDown(event: PointerEvent): void {
    swallowClickUntil = 0;
    if (rootEl === null || activeId !== null || !event.isPrimary) return;
    cfg = options.getConfig();
    if (cfg.disabled) return;
    if (event.pointerType === 'mouse' && (!cfg.mouse || event.button !== 0)) return;

    const keys = options.getKeys();
    // Deliberately no stopPropagation: an outer PopGesture (or native scrolling) should still get
    // this pointer when we cannot use it.
    if (keys.length < 2) return;

    // Every layout read happens here, before any style write. Interleaving them would force a
    // synchronous layout on the touch-down frame.
    const rect = rootEl.getBoundingClientRect();
    dirSign = options.isRtl() ? -1 : 1;
    if (!cfg.fullWidth) {
      const fromEdge = dirSign === 1 ? event.clientX - rect.left : rect.right - event.clientX;
      if (fromEdge > cfg.edgeWidth) return;
    }
    event.stopPropagation(); // nested instances: the innermost one that accepts wins
    width = rect.width || 1;
    resolveElements(keys);
    rememberTopScroll(keys);

    activeId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    axis = 'none';
    samples.length = 0;
    samples.push({ x: event.clientX, t: event.timeStamp });
    addPointerListeners();

    if (adoptInFlight(event.clientX)) {
      // The panel is already mid-flight, so the gesture is unambiguously horizontal.
      axis = 'x';
      capturePointer(event.pointerId);
      beginDrag();
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (event.pointerId !== activeId) return;
    const dx = (event.clientX - startX) * dirSign;
    const dy = event.clientY - startY;

    if (axis === 'none') {
      if (Math.abs(dy) > cfg.lockThreshold && Math.abs(dy) > Math.abs(dx)) {
        abort();
        return;
      }
      if (dx > cfg.lockThreshold && dx > Math.abs(dy)) {
        axis = 'x';
        // Capturing any earlier would steal vertical scrolling from the compositor for every touch.
        capturePointer(event.pointerId);
        beginDrag();
      } else {
        pushSample(event);
        return;
      }
    }

    pushSample(event);
    // No preventDefault: `touch-action: pan-y` already forbids horizontal panning, and pointermove
    // is frequently non-cancelable anyway. The other axis is handled by the overflow lock that
    // beginDrag() took, not here. Backward-only falls out of the clamp.
    schedule(clamp(dx / width, 0, 1));
  }

  function onPointerUp(event: PointerEvent): void {
    if (event.pointerId !== activeId) return;
    // A fast swipe may end before another pointermove is delivered. Process the release position
    // through the same axis lock and progress path before deciding whether to pop.
    onPointerMove(event);
    if (axis !== 'x') {
      finishPointer();
      return;
    }
    const v = velocity();
    const from = pendingProgress;
    const commit =
      v >= cfg.velocityThreshold
        ? true // a decisive fling beats position
        : v <= -cfg.velocityThreshold
          ? false // a reverse fling beats being past half
          : from > cfg.commitThreshold; // indecisive release -> the 50% rule
    // A deadline rather than a flag: a touch drag does not always produce a click, and a flag left
    // armed would eat the user's next real tap.
    swallowClickUntil = event.timeStamp + SWALLOW_CLICK_WINDOW;
    finishPointer();
    void release(commit, from, commit ? 1 : 0, v);
  }

  function onPointerCancel(event: PointerEvent): void {
    if (event.pointerId !== activeId) return;
    abort();
  }

  function onLostCapture(event: PointerEvent): void {
    if (event.pointerId !== activeId) return;
    // Touch and pen give the pointerdown target IMPLICIT capture. Re-targeting the pointer to the
    // root therefore fires lostpointercapture at that descendant, and it bubbles up to this window
    // listener: our own handover, not a loss. Only the element we captured to can lose the pointer.
    if (event.target !== captureEl) return;
    abort();
  }

  function onDragStart(event: Event): void {
    if (dragging) event.preventDefault();
  }

  /** Give up the current pointer. Animates back if the drag had already started. */
  function abort(): void {
    if (activeId === null) return;
    const wasDragging = dragging;
    const from = pendingProgress;
    finishPointer();
    if (wasDragging) void release(false, from, 0, 0);
  }

  /** Hard reset to the committed state: no animation, no model change. */
  function abortToRest(): void {
    const wasActive = dragging || animating;
    finishPointer();
    cancelRaf();
    for (const anim of anims) anim.cancel();
    anims = [];
    unlockScroll();
    park();
    clearWillChange();
    animating = false;
    if (dragging) {
      dragging = false;
      options.onDraggingChange(false);
    }
    if (wasActive && gestureActive) {
      gestureActive = false;
      options.onGestureEnd(false);
    }
  }

  function onClickCapture(event: MouseEvent): void {
    if (event.timeStamp > swallowClickUntil) return;
    swallowClickUntil = 0;
    // Without this, a swipe that started on a q-item fires that item's click on release.
    event.preventDefault();
    event.stopPropagation();
  }

  // -------------------------------------------------------------------------
  // Programmatic transitions
  // -------------------------------------------------------------------------

  function prepare(keys: PopGestureKey[]): void {
    cfg = options.getConfig();
    dirSign = options.isRtl() ? -1 : 1;
    width = rootEl === null ? 1 : rootEl.clientWidth || 1;
    resolveElements(keys);
  }

  async function pop(): Promise<boolean> {
    const keys = options.getKeys();
    if (rootEl === null || keys.length < 2) return false;
    if (activeId !== null) return false; // a live gesture owns the panels
    prepare(keys);
    gestureActive = false;
    await release(true, 0, 1, 0);
    return true;
  }

  async function enter(): Promise<void> {
    const keys = options.getKeys();
    if (rootEl === null || keys.length < 2) return;
    prepare(keys);
    // Place the freshly mounted panel off-screen and the one below it at rest-under-nothing.
    // Still inside the same microtask checkpoint as the patch, so this never reaches the screen.
    cancelRaf();
    pendingProgress = 1;
    writeFrame();
    if (topEl !== null) topEl.style.willChange = 'transform';
    if (underEl !== null) underEl.style.willChange = 'transform';
    if (dimEl !== null) dimEl.style.willChange = 'opacity';
    gestureActive = false;
    // commit: false - the stack already changed; this only runs the pixels back to rest.
    await release(false, 1, 0, 0);
  }

  function onStackChange(): void {
    if (committing) return; // our own commit; settle() re-parks right after nextTick
    if (dragging || animating) {
      abortToRest();
      return;
    }
    park();
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  function onMotionChange(event: MediaQueryListEvent): void {
    reduceMotion = event.matches;
  }

  function mount(root: HTMLElement): void {
    rootEl = root;
    root.addEventListener('pointerdown', onPointerDown, { passive: true });
    root.addEventListener('click', onClickCapture, { capture: true });

    motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    reduceMotion = motionQuery.matches;
    motionQuery.addEventListener('change', onMotionChange);

    // ResizeObserver, not window.resize: opening the Quasar drawer also changes our width.
    resizeObserver = new ResizeObserver(() => {
      const next = (rootEl?.clientWidth ?? 0) || 1;
      width = next;
      if (activeId !== null || animating) abortToRest();
      else park();
    });
    resizeObserver.observe(root);
  }

  function destroy(): void {
    finishPointer();
    cancelRaf();
    for (const anim of anims) anim.cancel();
    anims = [];
    unlockScroll();
    resizeObserver?.disconnect();
    resizeObserver = null;
    motionQuery?.removeEventListener('change', onMotionChange);
    motionQuery = null;
    rootEl?.removeEventListener('pointerdown', onPointerDown);
    rootEl?.removeEventListener('click', onClickCapture, { capture: true });
    rootEl = null;
  }

  return {
    mount,
    destroy,
    park,
    onStackChange,
    pop,
    enter,
    restoreScroll,
    clearScrollMemory,
    isAnimating: () => animating,
  };
}
