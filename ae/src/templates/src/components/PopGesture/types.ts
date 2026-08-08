/**
 * Public types for the PopGesture component.
 *
 * Note on optionality: `.quasar/tsconfig.json` enables `exactOptionalPropertyTypes`, so the
 * public props below are declared as `x?: T` and never `x?: T | undefined`. Parents must omit
 * a prop instead of passing an explicit `undefined`.
 */

/** Identity of a stack entry. Stable across pop -> re-push, which is what scroll memory keys on. */
export type PopGestureKey = string | number;

export interface PopGestureProps<TStep = unknown> {
  /** The stack. Index 0 is the bottom of the stack, the last entry is the visible top. */
  modelValue: readonly TStep[];

  /** Width (px) of the leading-edge hot zone that starts a swipe. Ignored when `fullWidth`. */
  edgeWidth?: number;
  /** Start a swipe anywhere on the panel instead of only near the leading edge. */
  fullWidth?: boolean;
  /** Accept mouse drags. Touch and pen are always accepted. */
  mouse?: boolean;
  /**
   * Blur the focused element when a swipe takes over, which also dismisses the virtual keyboard.
   *
   * Only text entry is blurred - a text-ish `<input>`, a `<textarea>` or a contenteditable host.
   * Buttons, links and other focusable chrome keep their focus, because blurring those would strand
   * a keyboard user with nothing focused after an aborted swipe.
   */
  blurOnDrag?: boolean;
  /** Push a history entry per `push()` so the browser/Android back button pops. See the SFC docs. */
  history?: boolean;

  /** How far the underlying panel travels, as a fraction of the width (iOS uses ~0.3). */
  parallax?: number;
  /** Opacity of the scrim over the covered panel when it is fully covered. */
  dimOpacity?: number;
  /** Render the soft shadow that rides the leading edge of the top panel. */
  shadow?: boolean;

  /** Upper bound (ms) for the release animation. The real duration is derived from velocity. */
  duration?: number;
  /** Easing for the release animation. */
  easing?: string;
  /** Progress past which an indecisive release commits the pop. */
  commitThreshold?: number;
  /** Velocity (px/ms) past which a fling decides the outcome regardless of position. */
  velocityThreshold?: number;
  /** Movement (px) required before the gesture locks to an axis. */
  lockThreshold?: number;

  /** Detach from the parent box: `position: fixed; inset: 0; height: 100dvh`. */
  fullscreen?: boolean;
  /** Ignore pointer input. Programmatic `push()` / `pop()` keep working. */
  disabled?: boolean;
  /** Wrap each slot in a managed, natively scrolling container. */
  scroller?: boolean;

  /** Derive a stable key for a step. Falls back to `step.id`, `step.key`, then the index. */
  stepKey?: (step: TStep, index: number) => PopGestureKey;
  /**
   * Called with the drag progress (0..1) on every written frame.
   *
   * This is a plain callback prop rather than an emit on purpose: an emit at display rate would
   * round-trip Vue's scheduler on the hot path. Keep the implementation free of reactive writes.
   */
  progressFn?: (progress: number) => void;
}

export interface PopGestureExpose<TStep = unknown> {
  /** Append a step and animate it in. Resolves after the enter animation. */
  push(step: TStep): Promise<void>;
  /** Animate the top step away and drop it from the stack. Resolves `false` if depth <= 1. */
  pop(): Promise<boolean>;
  /** Current stack depth. */
  readonly depth: number;
  /** True while a release / push / pop animation is running. */
  readonly isAnimating: boolean;
  /** Forget one remembered scroll offset, or all of them. */
  clearScrollMemory(key?: PopGestureKey): void;
}

/**
 * Flat, non-reactive snapshot of everything the engine needs from the props.
 *
 * The engine never sees a ref, a computed or the props object itself, so reactivity cannot leak
 * into the hot path. Fields are required-but-nullable rather than optional because
 * `exactOptionalPropertyTypes` would otherwise reject building this from possibly-undefined props.
 */
export interface PopGestureEngineConfig {
  edgeWidth: number;
  fullWidth: boolean;
  mouse: boolean;
  blurOnDrag: boolean;
  parallax: number;
  dimOpacity: number;
  duration: number;
  easing: string;
  commitThreshold: number;
  velocityThreshold: number;
  lockThreshold: number;
  disabled: boolean;
  progressFn: ((progress: number) => void) | undefined;
}

export interface PopGestureEngineOptions {
  /** Ordered keys of the current stack, bottom first. Read fresh, never cached. */
  getKeys: () => PopGestureKey[];
  /** Panel element for a key, or null when it is not mounted. */
  getPanel: (key: PopGestureKey) => HTMLElement | null;
  getConfig: () => PopGestureEngineConfig;
  isRtl: () => boolean;
  onDraggingChange: (dragging: boolean) => void;
  onGestureStart: () => void;
  onGestureEnd: (committed: boolean) => void;
  /** Emit `pop` + `update:modelValue`. Called synchronously, one microtask before the re-park. */
  onCommitPop: () => void;
}

export interface PopGestureEngine {
  mount(root: HTMLElement): void;
  destroy(): void;
  /** Write the rest state of every panel. The single source of truth for non-dragging pixels. */
  park(): void;
  /** React to a stack change that did not come from this engine. */
  onStackChange(): void;
  /** Animate the top panel away. Resolves `false` when there is nothing to pop. */
  pop(): Promise<boolean>;
  /** Animate a freshly mounted top panel in from the leading edge. */
  enter(): Promise<void>;
  restoreScroll(key: PopGestureKey, scroller: HTMLElement): void;
  clearScrollMemory(key?: PopGestureKey): void;
  isAnimating(): boolean;
}
