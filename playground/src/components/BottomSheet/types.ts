/**
 * Public types for the BottomSheet component.
 *
 * Note on optionality: `.quasar/tsconfig.json` enables `exactOptionalPropertyTypes`, so the
 * public props below are declared as `x?: T` and never `x?: T | undefined`. Parents must omit
 * a prop instead of passing an explicit `undefined`.
 *
 * Geometry: the sheet always has the container's height and moves with translateY. `y` is the
 * sheet's top edge; a step's visible height maps to `y = containerHeight - margin.bottom - height`,
 * and the sheet is fully closed once its top edge reaches the frame's bottom edge. Snap geometry is
 * recomputed after every resize and is never persisted.
 *
 * Margins: each step may float away from the container edges. The gap cannot come from the sheet
 * itself - a box that is translated down can never show its own bottom edge - so it is produced by
 * the frame, an inset clipping box between the root and the sheet. Its insets and bottom radius are
 * interpolated between the two bracketing steps on every drag frame, which is what makes a step
 * change morph the shape rather than jump it. Horizontal insets are real layout, so content
 * reflows with the sheet exactly as it does natively; the writes are skipped entirely when no step
 * declares a margin or a radius.
 *
 * Step commits happen at the start of a release, not at settle. That lets Vue mount the target
 * step's named slot while the sheet is growing toward it. Dismissal is committed only after the
 * sheet has animated off-screen so Vue cannot remove it early.
 */

/** A snap height: px (>1), fraction (0..1], `'NN%'`, `'NNpx'`, or measured content height. */
export type BottomSheetHeight = number | 'content' | `${number}%` | `${number}px`;

/**
 * A margin or radius length: px, `'NNpx'`, or `'NN%'` of the container width (horizontal) or
 * height (vertical). Unlike `BottomSheetHeight` a bare number is always px, because `12` as a
 * margin means 12px everywhere else on the platform and never 1200%.
 */
export type BottomSheetLength = number | `${number}%` | `${number}px`;

/** Gap between the sheet and the container at one step. Omitted edges are 0. */
export interface BottomSheetMargin {
  /** Shorthand for `left` and `right`; either one wins over it. */
  x?: BottomSheetLength;
  left?: BottomSheetLength;
  right?: BottomSheetLength;
  bottom?: BottomSheetLength;
  /**
   * Headroom above the sheet. This only caps how tall the step may resolve - the sheet is never
   * translated away from the top gap - so it behaves like a per-step `maxHeightFraction`.
   */
  top?: BottomSheetLength;
}

export interface BottomSheetSnapPoint {
  /** Stable identity. Doubles as the `v-model:step` value and per-step slot name. */
  name: string;
  /** Requested visible height. */
  height: BottomSheetHeight;
  /**
   * Gap between the sheet and the container at this step, interpolated while the sheet moves
   * between steps. A step with a `bottom` margin floats: it detaches from the container edge and
   * rounds its bottom corners.
   */
  margin?: BottomSheetMargin;
  /**
   * Corner radius at this step. Defaults to the CSS `--bs-radius`. Bottom corners round only
   * while `margin.bottom` is non-zero, so a flush step keeps square corners against the edge.
   */
  radius?: BottomSheetLength;
}

/** Resolved px insets written to the frame and the sheet while a step is active. */
export interface BottomSheetFrame {
  left: number;
  right: number;
  bottom: number;
  /** Top corner radius, carried by the sheet itself. */
  radius: number;
  /** Bottom corner radius, carried by the frame because it owns the visible bottom edge. */
  bottomRadius: number;
}

/** Resolved geometry for one step. Recomputed by every measure(); never persisted across resizes. */
export interface BottomSheetSnap {
  name: string;
  /** Visible height (px), clamped to the configured sheet range. Excludes the margins. */
  height: number;
  /** translateY (px) of the sheet's top edge: container height minus bottom margin and height. */
  y: number;
  /** Resolved margins and radii for this step. */
  frame: BottomSheetFrame;
}

export interface BottomSheetProps {
  /** Whether the sheet is open. Used by the default `v-model`. */
  modelValue: boolean;
  /** Active snap name. Used by `v-model:step`. */
  step?: string;
  /** Named detents. Each name is also available as a named slot. */
  snapPoints?: readonly BottomSheetSnapPoint[];

  /** Render as a modal with Teleport, scrim, focus trap and Escape handling. */
  modal?: boolean;
  /** Teleport target used in modal mode. */
  teleportTo?: string;
  /** Defer creating any DOM until the sheet is opened for the first time. */
  lazy?: boolean;
  /** Maximum scrim opacity while a modal sheet is open. */
  scrimOpacity?: number;
  /** Close a modal sheet when its scrim is clicked. */
  scrimClose?: boolean;
  /** Close the topmost modal sheet when Escape is pressed. */
  escClose?: boolean;
  /** Lock document scrolling while this modal sheet is open. */
  lockBodyScroll?: boolean;

  /** Allow a downward drag or fling past the smallest step to close the sheet. */
  dismissible?: boolean;
  /** Fraction of the smallest-step-to-closed travel that commits a slow dismissal. */
  dismissRatio?: number;

  /** Spring stiffness in per-second units. */
  stiffness?: number;
  /** Spring damping in per-second units. */
  damping?: number;
  /** Spring mass. */
  mass?: number;
  /** Maximum release duration in milliseconds. */
  maxDuration?: number;

  /** Release speed (px/ms) above which velocity decides the target. */
  velocityThreshold?: number;
  /** Horizon (ms) used to project a fling onto the snap points. */
  projectionMs?: number;
  /** Movement (px) required before the gesture locks vertically or bows out horizontally. */
  lockThreshold?: number;
  /** Rubber-band asymptote (px) above the tallest step. */
  overscrollTop?: number;
  /** Rubber-band asymptote (px) below the smallest non-dismissible step. */
  overscrollBottom?: number;
  /** Largest allowed visible height as a fraction of the container. */
  maxHeightFraction?: number;

  /** Accept primary-button mouse drags. Touch and pen are always accepted. */
  mouse?: boolean;
  /**
   * Blur the focused element when a drag takes over, which also dismisses the virtual keyboard.
   *
   * Only text entry is blurred - a text-ish `<input>`, a `<textarea>` or a contenteditable host.
   * Buttons, links and the drag handle keep their focus, because blurring those would strand a
   * keyboard user with nothing focused inside the sheet.
   */
  blurOnDrag?: boolean;
  /** Ignore pointer input. Programmatic methods remain available. */
  disabled?: boolean;

  /** Accessible name for the sheet dialog/group. */
  ariaLabel?: string;
  /** ID of an element that labels the sheet dialog/group. */
  ariaLabelledby?: string;
  /** Accessible name for the default drag handle. */
  handleLabel?: string;
  /** Selector focused first after a modal sheet opens. */
  initialFocus?: string;

  /**
   * Called on every written drag frame with translateY, visible height and open fraction.
   *
   * This is a callback prop rather than an emit so the hot path never enters Vue's scheduler.
   */
  progressFn?: (y: number, height: number, openFraction: number) => void;
}

export interface BottomSheetEmits {
  'update:modelValue': [open: boolean];
  'update:step': [name: string, index: number];
  'drag-start': [];
  'drag-end': [result: { step: string; dismissed: boolean }];
}

export interface BottomSheetExpose {
  /** Open at the requested step, or the current/smallest usable step when omitted. */
  open(step?: string): Promise<void>;
  /** Animate fully closed. */
  close(): Promise<void>;
  /** Move to a named step. Resolves false when the name is not usable. */
  snapTo(name: string): Promise<boolean>;
  /** Re-read all layout geometry and park on the current named step. */
  remeasure(): void;
  /** Current resolved step name. */
  readonly step: string | undefined;
  /** Current resolved step index, ordered by position: bottom-most step first. */
  readonly stepIndex: number;
  /** True while a pointer owns the sheet. */
  readonly isDragging: boolean;
  /** True while a WAAPI release is running. */
  readonly isAnimating: boolean;
  /** Current resolved snap heights, ordered by position: bottom-most step first. */
  readonly snapHeights: readonly number[];
}

/** Flat, non-reactive snapshot of every prop the engine needs. */
export interface BottomSheetEngineConfig {
  snapPoints: readonly BottomSheetSnapPoint[];
  scrimOpacity: number;
  dismissible: boolean;
  dismissRatio: number;
  stiffness: number;
  damping: number;
  mass: number;
  maxDuration: number;
  velocityThreshold: number;
  projectionMs: number;
  lockThreshold: number;
  overscrollTop: number;
  overscrollBottom: number;
  maxHeightFraction: number;
  mouse: boolean;
  blurOnDrag: boolean;
  disabled: boolean;
  progressFn: ((y: number, height: number, openFraction: number) => void) | undefined;
}

export type BottomSheetPart =
  'frame' | 'sheet' | 'scroll' | 'content' | 'grab' | 'scrim' | 'header' | 'footer';

export interface BottomSheetEngineOptions {
  getConfig(): BottomSheetEngineConfig;
  isOpen(): boolean;
  getStep(): string | undefined;
  getPart(part: BottomSheetPart): HTMLElement | null;
  onDraggingChange(dragging: boolean): void;
  onGestureStart(): void;
  onGestureEnd(result: { step: string; dismissed: boolean }): void;
  /** Emit `update:step`. Called at the start of a release, before the target slot patches. */
  onStepCommit(name: string, index: number): void;
  /** Emit `update:modelValue: false`. Called from settle(), after the sheet is off-screen. */
  onDismiss(): void;
  // There is deliberately no isRtl(): this gesture is purely vertical and never mirrors.
}

export interface BottomSheetEngine {
  mount(root: HTMLElement): void;
  destroy(): void;
  /** Write the committed rest state. */
  park(): void;
  remeasure(): void;
  /** Reconcile an external open or step model change. */
  onModelChange(): void;
  openTo(name?: string): Promise<void>;
  close(): Promise<void>;
  snapTo(name: string): Promise<boolean>;
  /** Move by sorted step index. Positive moves the sheet up. */
  stepBy(delta: number): Promise<boolean>;
  isDragging(): boolean;
  isAnimating(): boolean;
  getStepIndex(): number;
  getStepName(): string | undefined;
  getSnapHeights(): readonly number[];
}
