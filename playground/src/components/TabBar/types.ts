/**
 * Public types for the TabBar component.
 *
 * Note on optionality: `.quasar/tsconfig.json` enables `exactOptionalPropertyTypes`, so the
 * public props below are declared as `x?: T` and never `x?: T | undefined`. Parents must omit
 * a prop instead of passing an explicit `undefined`.
 *
 * Geometry: the bar's outer box is owned by CSS and never changes at runtime. Everything the
 * engine animates - the glass capsule, the selection pill, every item - is positioned inside that
 * stable box, which is what makes an item-set morph a pure FLIP with no container reflow.
 *
 * Main axis: a horizontal bar measures along x, a vertical rail along y. The engine stores one
 * `start`/`size` pair per element and picks the axis once per layout epoch, so there is no
 * horizontal/vertical branching on any write path.
 */

/** A single tab. `name` is the identity: the `v-model` value, the slot name and the morph key. */
export interface TabBarItem {
  /** Stable identity. Doubles as the `v-model` value and the per-item slot name. */
  name: string;
  /** Visible caption. Omit together with `labels: false` for an icon-only bar. */
  label?: string;
  /** Icon name passed to `QIcon`, used when the tab is not selected. */
  icon?: string;
  /** Icon name used while the tab is selected. Falls back to `icon`. */
  iconActive?: string;
  /** Badge content rendered on the icon's trailing corner. */
  badge?: string | number;
  /** `search` turns this tab into the trigger that morphs the bar into a search field. */
  role?: 'tab' | 'search';
  /** Render the tab but reject selection. */
  disabled?: boolean;
}

/** `bar` is the normal tab strip; `search` is the morphed search field. */
export type TabBarMode = 'bar' | 'search';

/** `auto` switches to a vertical rail once the available width reaches `sidebarAt`. */
export type TabBarOrientation = 'auto' | 'horizontal' | 'vertical';

/** Bundled looks. All three are just different values for the same `--tb-*` custom properties. */
export type TabBarPreset = 'glass' | 'solid' | 'plain';

/** `equal` gives every tab the same share of the bar; `auto` sizes each tab to its content. */
export type TabBarItemWidth = 'equal' | 'auto';

/**
 * What to do with the live backdrop while the capsule is resizing.
 *
 * `keep` looks best but re-samples and re-blurs the backdrop on every frame of a minimize, which
 * is the single most expensive thing this component can do. `freeze` swaps the blur for a static
 * translucent fill for the duration of the motion and restores it at settle.
 */
export type TabBarGlassMotion = 'keep' | 'freeze';

/** Snapshot handed to `stateFn` on every committed state change. */
export interface TabBarState {
  mode: TabBarMode;
  minimized: boolean;
  vertical: boolean;
  /** Selected item name, or undefined when `modelValue` matches no rendered item. */
  active: string | undefined;
  /** Index of the selected item among the rendered items, or -1. */
  activeIndex: number;
}

export interface TabBarProps {
  /** Selected item name. Used by the default `v-model`. */
  modelValue: string;
  /** The tabs, in visual order. A NEW array reference is required to trigger a morph. */
  items: readonly TabBarItem[];
  /** Search query. Used by `v-model:search`. */
  search?: string;

  /** Pin to the viewport (`position: fixed`) instead of the nearest positioned ancestor. */
  fixed?: boolean;
  /** Render as a detached, centred capsule floating over the content, iOS 26 style. */
  floating?: boolean;
  /** Bar or rail. `auto` decides from the available width and `sidebarAt`. */
  orientation?: TabBarOrientation;
  /** Available width (px) at which `orientation: 'auto'` switches to a vertical rail. */
  sidebarAt?: number;
  /** How tabs share the bar's main axis. */
  itemWidth?: TabBarItemWidth;
  /** Bundled visual preset. Every value it sets can be overridden with `--tb-*` properties. */
  preset?: TabBarPreset;
  /** Render item labels. */
  labels?: boolean;
  /** Highlight tabs while dragging and activate the enabled tab under the pointer on release. */
  scrubbable?: boolean;

  /** Collapse everything past this many tabs into a trailing overflow tab. */
  maxVisible?: number;
  /** Identity of the synthesized overflow tab. */
  moreName?: string;
  /** Label of the synthesized overflow tab. */
  moreLabel?: string;
  /** Icon of the synthesized overflow tab. */
  moreIcon?: string;

  /** Shrink the bar to a compact capsule while the scroll target is scrolled away from the top. */
  minimize?: boolean;
  /** What to watch for `minimize`. A selector is resolved once per layout epoch. */
  scrollTarget?: string | HTMLElement | Window;
  /** Uninterrupted travel (px) in one direction that flips the minimized state. */
  minimizeThreshold?: number;
  /** Scroll offset (px) at or below which the bar always returns to its expanded size. */
  revealOffset?: number;
  /** Main-axis size (px) of the minimized capsule. */
  minimizedSize?: number;
  /** Keep the selected tab's label visible while minimized. */
  minimizedLabels?: boolean;

  /** Placeholder for the built-in search field. */
  searchPlaceholder?: string;
  /** Accessible name for the built-in search field. */
  searchLabel?: string;

  /** Backdrop policy while the capsule resizes. See {@link TabBarGlassMotion}. */
  glassDuringMotion?: TabBarGlassMotion;

  /** Spring stiffness in per-second units. */
  stiffness?: number;
  /** Spring damping in per-second units. */
  damping?: number;
  /** Spring mass. */
  mass?: number;
  /** Maximum transition duration in milliseconds. */
  maxDuration?: number;

  /** Main-axis inset (px) of the selection pill inside the tab it sits on. */
  pillInset?: number;
  /**
   * How far the pill stretches along its direction of travel, as a fraction of the pill's size at
   * full-bar travel. 0 disables the liquid stretch and moves a rigid pill.
   */
  pillStretch?: number;
  /** How much of the stretch is paid back as a cross-axis squash. 0 keeps the pill's thickness. */
  pillSquash?: number;
  /**
   * Fraction of a transition over which items cross-fade.
   *
   * Items fade out over the FIRST `fadeFraction` of a minimize and fade in over the LAST
   * `fadeFraction` of an expand. Shaping the fade this way is what lets the bar avoid an
   * `overflow: hidden` clip - tabs are already invisible by the time the capsule is small enough
   * to cut them off, and a clip on the capsule would break `backdrop-filter` on iOS.
   */
  fadeFraction?: number;

  /** Ignore pointer and keyboard input. Programmatic methods remain available. */
  disabled?: boolean;
  /** Accessible name for the tab list. */
  ariaLabel?: string;

  /**
   * Called with a snapshot on every committed state change - never per frame.
   *
   * This component runs no JavaScript per animation frame at all: transitions are handed to WAAPI
   * as sampled spring timing and scroll input is threshold-based, so there is nothing meaningful
   * to report at display rate. It is a callback prop rather than an emit to match the rest of the
   * library, and so a consumer can write to the DOM from it without entering Vue's scheduler.
   */
  stateFn?: (state: TabBarState) => void;
}

export interface TabBarEmits {
  'update:modelValue': [name: string];
  'update:search': [value: string];
  /** A tab was activated by the user. Not emitted for programmatic `select()`. */
  select: [name: string, item: TabBarItem];
  /** The overflow tab was activated, with the items it stands for. */
  more: [items: TabBarItem[]];
  'search-open': [];
  'search-close': [];
  'search-submit': [value: string];
  'minimized-change': [minimized: boolean];
}

export interface TabBarExpose {
  /** Move the selection. Resolves false when the name is not a selectable rendered tab. */
  select(name: string): Promise<boolean>;
  /** Return to the full-size bar. */
  expand(): Promise<void>;
  /** Collapse to the compact capsule. */
  minimize(): Promise<void>;
  /** Morph into the search field and focus it. Call synchronously from a user gesture. */
  openSearch(): Promise<void>;
  /** Morph back into the tab strip. */
  closeSearch(): Promise<void>;
  /** Re-read all layout geometry and re-park. */
  remeasure(): void;
  /** Current mode. */
  readonly mode: TabBarMode;
  /** Whether the bar is currently collapsed. */
  readonly minimized: boolean;
  /** Whether the bar is currently rendering as a vertical rail. */
  readonly vertical: boolean;
  /** True while a WAAPI transition is running. */
  readonly isAnimating: boolean;
}

/** Flat, non-reactive snapshot of every prop the engine needs. */
export interface TabBarEngineConfig {
  orientation: TabBarOrientation;
  sidebarAt: number;
  minimize: boolean;
  scrollTarget: string | HTMLElement | Window | null;
  minimizeThreshold: number;
  revealOffset: number;
  minimizedSize: number;
  minimizedLabels: boolean;
  glassDuringMotion: TabBarGlassMotion;
  stiffness: number;
  damping: number;
  mass: number;
  maxDuration: number;
  pillInset: number;
  pillStretch: number;
  pillSquash: number;
  fadeFraction: number;
  disabled: boolean;
  stateFn: ((state: TabBarState) => void) | undefined;
}

export type TabBarPart =
  | 'bar'
  | 'shadow'
  | 'glass'
  | 'pill'
  | 'items'
  | 'ghosts'
  | 'search'
  | 'search-input';

export interface TabBarEngineOptions {
  getConfig(): TabBarEngineConfig;
  /** Current `modelValue`. Read fresh, never cached. */
  getActive(): string;
  getPart(part: TabBarPart): HTMLElement | null;
  /** Report the resolved axis so the SFC can set its orientation class. */
  onVerticalChange(vertical: boolean): void;
  /** Report a scroll-driven or programmatic collapse. */
  onMinimizedChange(minimized: boolean): void;
  /** Report a mode change. Emitted before the morph starts so slots can patch during it. */
  onModeChange(mode: TabBarMode): void;
}

export interface TabBarEngine {
  mount(root: HTMLElement): void;
  destroy(): void;
  /** Write the committed rest state. The single source of truth for non-animated pixels. */
  park(): void;
  remeasure(): void;
  /** Reconcile an external `modelValue` change. */
  onModelChange(): void;
  /**
   * Snapshot every item's rect and clone them into the ghost layer.
   *
   * Must run BEFORE Vue patches the item list - i.e. from a `flush: 'pre'` watcher. Every item is
   * cloned because the leaving set is not known yet; `afterItemsChange()` drops the clones whose
   * key survived, which is invisible because both halves run inside the same frame.
   */
  beforeItemsChange(): void;
  /** Measure the patched list, invert the survivors and play the morph. */
  afterItemsChange(): void;
  /** Whether `name` is a rendered, enabled tab. The SFC checks this before emitting a change. */
  canSelect(name: string): boolean;
  /**
   * Resolve a roving-navigation step over the rendered, enabled tabs.
   *
   * `delta` is relative to the selected tab, or an absolute index when `absolute` is set.
   * Returns undefined when there is nowhere to go.
   */
  keyAt(delta: number, absolute?: boolean): string | undefined;
  setMinimized(minimized: boolean): Promise<void>;
  openSearch(): Promise<void>;
  closeSearch(): Promise<void>;
  isAnimating(): boolean;
  isMinimized(): boolean;
  isVertical(): boolean;
  getMode(): TabBarMode;
  // There is deliberately no isRtl(): every offset is measured as a delta from the bar's own
  // border box, which already accounts for direction.
}
