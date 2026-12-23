<template>
  <div
    ref="root"
    class="tab-bar"
    :class="[
      `tab-bar--${preset}`,
      {
        'tab-bar--fixed': fixed,
        'tab-bar--floating': floating,
        'tab-bar--vertical': vertical,
        'tab-bar--auto-width': itemWidth === 'auto',
        'tab-bar--minimized': minimizedState,
        'tab-bar--searching': mode === 'search',
        'tab-bar--disabled': disabled,
      },
    ]"
  >
    <div class="tab-bar__bar" data-tb-bar>
      <div class="tab-bar__shadow" data-tb-shadow aria-hidden="true" />

      <div class="tab-bar__glass" data-tb-glass aria-hidden="true">
        <slot name="background" />
      </div>

      <div class="tab-bar__pill" data-tb-pill aria-hidden="true" />

      <div
        class="tab-bar__items"
        :class="{ 'tab-bar__items--scrubbable': canScrub }"
        data-tb-items
        role="tablist"
        :aria-label="ariaLabel"
        :aria-orientation="vertical ? 'vertical' : 'horizontal'"
        @keydown="onKeydown"
        @pointerdown="onScrubStart"
        @pointermove="onScrubMove"
        @pointerup="onScrubEnd"
        @pointercancel="onScrubCancel"
        @lostpointercapture.self="onScrubCancel"
      >
        <button
          v-for="item in visibleItems"
          :key="item.name"
          class="tab-bar__item"
          :class="{ 'tab-bar__item--scrub-target': item.name === scrubTarget }"
          data-tb-item
          :data-tb-key="item.name"
          type="button"
          role="tab"
          :aria-selected="item.name === modelValue"
          :aria-label="labels ? undefined : item.label"
          :tabindex="item.name === tabbableName ? 0 : -1"
          :disabled="disabled || item.disabled"
          @click="onItemClick($event, item)"
        >
          <slot name="item" :item="item" :active="item.name === modelValue">
            <span class="tab-bar__icon" data-tb-icon>
              <slot name="icon" :item="item" :active="item.name === modelValue">
                <QIcon
                  class="tab-bar__glyph tab-bar__glyph--idle"
                  :name="item.icon ?? ''"
                  :size="iconSize"
                />
                <QIcon
                  class="tab-bar__glyph tab-bar__glyph--active"
                  :name="item.iconActive ?? item.icon ?? ''"
                  :size="iconSize"
                />
              </slot>
              <span v-if="item.badge !== undefined" class="tab-bar__badge">
                <slot name="badge" :item="item">{{ item.badge }}</slot>
              </span>
            </span>
            <span v-if="labels && item.label !== undefined" class="tab-bar__label" data-tb-label>
              <slot name="label" :item="item" :active="item.name === modelValue">{{
                item.label
              }}</slot>
            </span>
          </slot>
        </button>
      </div>

      <div class="tab-bar__ghosts" data-tb-ghosts aria-hidden="true" />

      <div class="tab-bar__search" data-tb-search>
        <slot name="search" :close="closeSearch">
          <QIcon class="tab-bar__search-icon" name="search" :size="iconSize" aria-hidden="true" />
          <input
            ref="searchInput"
            class="tab-bar__search-input"
            data-tb-search-input
            type="search"
            enterkeyhint="search"
            :value="search"
            :placeholder="searchPlaceholder"
            :aria-label="searchLabel"
            @input="onSearchInput"
            @keydown="onSearchKeydown"
          />
          <button
            type="button"
            class="tab-bar__search-close"
            :aria-label="searchCloseLabel"
            @click="onSearchCloseClick"
          >
            <QIcon name="close" :size="iconSize" />
          </button>
        </slot>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
/**
 * TabBar - an iOS 26 "Liquid Glass" tab bar.
 *
 * Vue owns the item list, the slots and every ARIA attribute; the closure engine owns geometry and
 * pixels. Nothing in this file writes an animated style, and nothing in the engine reads a ref.
 *
 * The outer box never changes size at runtime. `floating` gives the bar a fixed max width and the
 * tabs redistribute inside it, so swapping the item set is a pure FLIP with no container reflow -
 * which is exactly what makes the morph exact rather than approximate.
 *
 * Two things about `backdrop-filter` constrain the markup, and both are load-bearing:
 *
 *  - The glass is a SIBLING of the tab strip, not its parent. An ancestor that establishes a
 *    backdrop root (`filter`, `opacity < 1`, `mask`, `contain: paint`, or `will-change` naming any
 *    of them) silently cancels a descendant's backdrop-filter, and the tab strip is animated with
 *    opacity constantly.
 *  - For the same reason the bar uses `contain: layout style` and never `paint`. If a consumer
 *    puts this component inside an ancestor that establishes a backdrop root, the blur will
 *    disappear and no amount of local CSS can bring it back.
 *
 * Item changes are watched by REFERENCE. Mutating `items` in place will not morph; pass a new
 * array, which is what a screen transition naturally produces anyway.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue';
import { QIcon } from 'quasar';
import type {
  TabBarEmits,
  TabBarEngineConfig,
  TabBarExpose,
  TabBarItem,
  TabBarMode,
  TabBarPart,
  TabBarProps,
} from './types';
import { useTabBarEngine } from './useTabBarEngine';

defineOptions({ name: 'TabBar' });

const props = withDefaults(defineProps<TabBarProps>(), {
  fixed: false,
  floating: true,
  orientation: 'horizontal',
  sidebarAt: 1024,
  itemWidth: 'equal',
  preset: 'glass',
  labels: true,
  scrubbable: false,
  maxVisible: 0,
  moreName: '__more',
  moreLabel: 'More',
  moreIcon: 'more_horiz',
  minimize: false,
  scrollTarget: 'window',
  minimizeThreshold: 24,
  revealOffset: 8,
  minimizedSize: 96,
  minimizedLabels: false,
  searchPlaceholder: 'Search',
  searchLabel: 'Search',
  glassDuringMotion: 'keep',
  stiffness: 420,
  damping: 34,
  mass: 1,
  maxDuration: 700,
  pillInset: 4,
  pillStretch: 0.22,
  pillSquash: 0.55,
  fadeFraction: 0.45,
  disabled: false,
  ariaLabel: 'Tabs',
});

const emit = defineEmits<TabBarEmits>();
const rootEl = useTemplateRef<HTMLElement>('root');
const searchInputEl = useTemplateRef<HTMLInputElement>('searchInput');

/** The only reactive values the engine writes back. */
const vertical = shallowRef(false);
const minimizedState = shallowRef(false);
const mode = shallowRef<TabBarMode>('bar');

const searchCloseLabel = 'Close search';
const iconSize = '24px';

let mountedRoot: HTMLElement | null = null;

// ---------------------------------------------------------------------------
// Item resolution
// ---------------------------------------------------------------------------

const overflowItems = computed<TabBarItem[]>(() => {
  const limit = props.maxVisible;
  if (limit <= 0 || props.items.length <= limit) return [];
  return props.items.slice(limit - 1);
});

const visibleItems = computed<TabBarItem[]>(() => {
  const limit = props.maxVisible;
  if (limit <= 0 || props.items.length <= limit) return [...props.items];
  const kept = props.items.slice(0, limit - 1);
  // Keep the selection reachable: a selected tab that fell into the overflow takes the last
  // visible slot, and the tab it displaces moves into the overflow instead.
  if (!kept.some((item) => item.name === props.modelValue)) {
    const active = props.items.find((item) => item.name === props.modelValue);
    if (active !== undefined && kept.length > 0) kept[kept.length - 1] = active;
  }
  return [
    ...kept,
    { name: props.moreName, label: props.moreLabel, icon: props.moreIcon, role: 'tab' as const },
  ];
});

/** Roving tabindex anchor. Falls back to the first enabled tab when nothing is selected. */
const tabbableName = computed<string | undefined>(() => {
  const selected = visibleItems.value.find((item) => item.name === props.modelValue);
  if (selected !== undefined) return selected.name;
  return visibleItems.value.find((item) => item.disabled !== true)?.name;
});

// ---------------------------------------------------------------------------
// Engine wiring
// ---------------------------------------------------------------------------

function getConfig(): TabBarEngineConfig {
  return {
    orientation: props.orientation,
    sidebarAt: props.sidebarAt,
    minimize: props.minimize,
    scrollTarget: props.scrollTarget ?? null,
    minimizeThreshold: props.minimizeThreshold,
    revealOffset: props.revealOffset,
    minimizedSize: props.minimizedSize,
    minimizedLabels: props.minimizedLabels,
    glassDuringMotion: props.glassDuringMotion,
    stiffness: props.stiffness,
    damping: props.damping,
    mass: props.mass,
    maxDuration: props.maxDuration,
    pillInset: props.pillInset,
    pillStretch: props.pillStretch,
    pillSquash: props.pillSquash,
    fadeFraction: props.fadeFraction,
    disabled: props.disabled,
    stateFn: props.stateFn,
  };
}

/** `:scope >` prevents a nested TabBar's data attributes from being mistaken for ours. */
function getPart(part: TabBarPart): HTMLElement | null {
  const root = rootEl.value;
  if (root === null) return null;
  const bar = root.querySelector<HTMLElement>(':scope > [data-tb-bar]');
  if (bar === null) return null;
  if (part === 'bar') return bar;
  if (part === 'search-input') {
    return bar.querySelector<HTMLElement>(':scope > [data-tb-search] [data-tb-search-input]');
  }
  return bar.querySelector<HTMLElement>(`:scope > [data-tb-${part}]`);
}

const engine = useTabBarEngine({
  getConfig,
  getActive: () => props.modelValue,
  getPart,
  onVerticalChange: (value) => {
    vertical.value = value;
  },
  onMinimizedChange: (value) => {
    minimizedState.value = value;
    emit('minimized-change', value);
  },
  onModeChange: (value) => {
    mode.value = value;
    if (value === 'search') emit('search-open');
    else emit('search-close');
  },
});

function mountEngine(): void {
  const root = rootEl.value;
  if (root === null || root === mountedRoot) return;
  if (mountedRoot !== null) engine.destroy();
  mountedRoot = root;
  engine.mount(root);

  if (import.meta.env.DEV) {
    const seen = new Set<string>();
    for (const item of props.items) {
      if (seen.has(item.name)) {
        console.warn(`[TabBar] duplicate item name: ${item.name}. Morphing needs unique names.`);
      }
      seen.add(item.name);
    }
    if (!props.items.some((item) => item.name === props.modelValue)) {
      console.warn(`[TabBar] modelValue "${props.modelValue}" matches no item.`);
    }
  }
}

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------

const canScrub = computed(
  () => props.scrubbable && !props.disabled && !minimizedState.value && mode.value === 'bar',
);
const scrubTarget = shallowRef<string>();
let scrubPointer: number | null = null;
let handledPointerPress = false;

function scrubButton(strip: HTMLElement, target: EventTarget | null): HTMLButtonElement | null {
  const button = target instanceof Element ? target.closest('[data-tb-item]') : null;
  return button instanceof HTMLButtonElement && button.parentElement === strip && !button.disabled
    ? button
    : null;
}

function buttonAtPointer(event: PointerEvent): HTMLButtonElement | null {
  const strip = event.currentTarget as HTMLElement;
  return scrubButton(strip, strip.ownerDocument.elementFromPoint(event.clientX, event.clientY));
}

function onScrubStart(event: PointerEvent): void {
  if (!event.isPrimary || event.button !== 0 || scrubPointer !== null) return;
  handledPointerPress = false;
  if (!canScrub.value) return;
  const strip = event.currentTarget as HTMLElement;
  const button = scrubButton(strip, event.target);
  if (button === null) return;

  // Keep tracking outside the strip. Focus the release target ourselves, including on touch
  // where a compatibility mousedown could otherwise move focus after opening search.
  event.preventDefault();
  strip.setPointerCapture(event.pointerId);
  handledPointerPress = true;
  scrubPointer = event.pointerId;
  scrubTarget.value = button.dataset.tbKey;
}

function onScrubMove(event: PointerEvent): void {
  if (event.pointerId === scrubPointer) scrubTarget.value = buttonAtPointer(event)?.dataset.tbKey;
}

function resetScrub(): void {
  scrubPointer = null;
  scrubTarget.value = undefined;
}

function onScrubCancel(event: PointerEvent): void {
  if (event.pointerId === scrubPointer) resetScrub();
}

function onScrubEnd(event: PointerEvent): void {
  if (event.pointerId !== scrubPointer) return;
  resetScrub();
  const button = buttonAtPointer(event);
  if (!canScrub.value || button === null) return;
  const item = visibleItems.value.find((candidate) => candidate.name === button.dataset.tbKey);
  if (item === undefined) return;
  button.focus({ preventScroll: true });
  activate(item);
}

watch(canScrub, resetScrub);

function activate(item: TabBarItem): void {
  if (item.role === 'search') {
    // Synchronous on purpose: openSearch() focuses the field before its first await, and iOS only
    // raises the virtual keyboard for a focus() that happens inside the originating gesture task.
    void engine.openSearch();
    return;
  }
  if (item.name === props.moreName && overflowItems.value.length > 0) {
    emit('more', overflowItems.value);
    return;
  }
  if (!engine.canSelect(item.name)) return;
  if (item.name !== props.modelValue) emit('update:modelValue', item.name);
  emit('select', item.name, item);
}

function onItemClick(event: MouseEvent, item: TabBarItem): void {
  // Touch browsers can still synthesize a click on the item after pointerup.
  if (handledPointerPress && event.detail > 0) return;
  if (props.disabled || item.disabled === true) return;
  // A tap on the compact capsule restores the bar rather than re-selecting the tab it shows.
  if (engine.isMinimized()) {
    void engine.setMinimized(false);
    return;
  }
  activate(item);
}

function focusItem(name: string): void {
  const items = getPart('items');
  items
    ?.querySelector<HTMLElement>(`:scope > [data-tb-key="${CSS.escape(name)}"]`)
    ?.focus({ preventScroll: true });
}

function onKeydown(event: KeyboardEvent): void {
  if (props.disabled) return;
  let name: string | undefined;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
      name = engine.keyAt(1);
      break;
    case 'ArrowLeft':
    case 'ArrowUp':
      name = engine.keyAt(-1);
      break;
    case 'Home':
      name = engine.keyAt(0, true);
      break;
    case 'End':
      name = engine.keyAt(Number.MAX_SAFE_INTEGER, true);
      break;
    default:
      return;
  }
  event.preventDefault();
  if (name === undefined) return;
  const item = visibleItems.value.find((candidate) => candidate.name === name);
  if (item === undefined) return;
  activate(item);
  const target = name;
  void nextTick(() => focusItem(target));
}

function onSearchInput(event: Event): void {
  const target = event.target;
  if (target instanceof HTMLInputElement) emit('update:search', target.value);
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    void closeSearch();
    return;
  }
  if (event.key !== 'Enter') return;
  event.preventDefault();
  emit('search-submit', searchInputEl.value?.value ?? props.search ?? '');
}

function onSearchCloseClick(): void {
  void closeSearch();
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

async function select(name: string): Promise<boolean> {
  if (!engine.canSelect(name)) return false;
  if (name !== props.modelValue) {
    emit('update:modelValue', name);
    await nextTick();
  }
  return true;
}

function expand(): Promise<void> {
  return engine.setMinimized(false);
}

function minimizeBar(): Promise<void> {
  return engine.setMinimized(true);
}

function openSearch(): Promise<void> {
  return engine.openSearch();
}

async function closeSearch(): Promise<void> {
  const returnTo = props.items.find((item) => item.role === 'search')?.name;
  await engine.closeSearch();
  if (returnTo !== undefined) focusItem(returnTo);
}

function remeasure(): void {
  engine.remeasure();
}

// ---------------------------------------------------------------------------
// Reactive bridges
// ---------------------------------------------------------------------------

watch(
  () => props.modelValue,
  () => engine.onModelChange(),
  { flush: 'post' },
);

// Two halves of one FLIP. The `pre` watcher runs before this component re-renders, so it still
// sees the outgoing DOM; the `post` watcher runs after the patch, so it sees the incoming layout.
watch(
  () => props.items,
  () => engine.beforeItemsChange(),
  { flush: 'pre' },
);

watch(
  () => props.items,
  () => engine.afterItemsChange(),
  { flush: 'post' },
);

// Layout-affecting props. `preset` is absent on purpose: it only swaps custom properties.
watch(
  () =>
    [
      props.itemWidth,
      props.labels,
      props.floating,
      props.fixed,
      props.orientation,
      props.sidebarAt,
      props.maxVisible,
      props.minimize,
      props.scrollTarget,
      props.minimizedSize,
      props.pillInset,
    ] as const,
  () => engine.remeasure(),
  { flush: 'post' },
);

onMounted(mountEngine);

onBeforeUnmount(() => {
  engine.destroy();
  mountedRoot = null;
});

defineExpose<TabBarExpose>({
  select,
  expand,
  minimize: minimizeBar,
  openSearch,
  closeSearch,
  remeasure,
  get mode() {
    return engine.getMode();
  },
  get minimized() {
    return engine.isMinimized();
  },
  get vertical() {
    return engine.isVertical();
  },
  get isAnimating() {
    return engine.isAnimating();
  },
});
</script>

<style lang="scss" scoped>
.tab-bar {
  --tb-height: 56px;
  --tb-rail-width: 88px;
  --tb-max-width: 420px;
  --tb-gap: 10px;
  --tb-radius: 999px;
  --tb-pill-inset: 6px;
  --tb-pill-radius: 999px;
  --tb-blur: 24px;
  --tb-saturate: 180%;
  --tb-glass-bg: rgba(255, 255, 255, 0.62);
  --tb-glass-frozen-bg: rgba(247, 247, 249, 0.94);
  --tb-glass-edge: rgba(255, 255, 255, 0.7);
  --tb-shadow: 0 10px 30px rgba(0, 0, 0, 0.16);
  --tb-pill-bg: rgba(255, 255, 255, 0.92);
  --tb-pill-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
  --tb-color: rgba(0, 0, 0, 0.5);
  --tb-color-active: #0a84ff;
  --tb-label-size: 10px;
  --tb-icon-fade: 180ms;

  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  display: flex;
  align-items: flex-end;
  justify-content: center;
  // Only the capsule is interactive, so the content beside a floating bar stays reachable.
  pointer-events: none;
  // Deliberately no `contain: paint`, no `filter`, no `opacity` and no `isolation` anywhere on
  // this subtree: each of those establishes a backdrop root and would silently kill the blur.
}

.tab-bar--fixed {
  position: fixed;
}

.tab-bar--floating {
  padding: var(--tb-gap);
  padding-bottom: max(env(safe-area-inset-bottom, 0px), var(--tb-gap));
}

.tab-bar__bar {
  position: relative;
  width: 100%;
  max-width: var(--tb-max-width);
  min-height: var(--tb-height);
  pointer-events: auto;
  contain: layout style;
}

.tab-bar:not(.tab-bar--floating) {
  .tab-bar__bar {
    --tb-radius: 0;
    --tb-shadow: 0 -1px 0 rgba(0, 0, 0, 0.08);
    max-width: none;
    padding-bottom: env(safe-area-inset-bottom, 0px);
  }
}

// ---------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------

.tab-bar__shadow,
.tab-bar__glass {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  border-radius: var(--tb-radius);
  pointer-events: none;
}

.tab-bar__shadow {
  box-shadow: var(--tb-shadow);
}

.tab-bar__glass {
  overflow: hidden;
}

.tab-bar--glass .tab-bar__glass {
  background: var(--tb-glass-bg);
  backdrop-filter: blur(var(--tb-blur)) saturate(var(--tb-saturate));
  -webkit-backdrop-filter: blur(var(--tb-blur)) saturate(var(--tb-saturate));
  // The specular edge: a bright top rim and a darker bottom rim, plus a hairline outline. This is
  // what reads as "glass" once the blur is behind it.
  box-shadow:
    inset 0 0.5px 0 var(--tb-glass-edge),
    inset 0 -0.5px 0 rgba(0, 0, 0, 0.06),
    inset 0 0 0 0.5px rgba(255, 255, 255, 0.45);
}

.tab-bar--solid .tab-bar__glass {
  background: var(--tb-glass-frozen-bg);
  box-shadow: inset 0 0 0 0.5px rgba(0, 0, 0, 0.06);
}

.tab-bar--plain .tab-bar__glass {
  background: transparent;
}

.tab-bar--plain .tab-bar__shadow {
  box-shadow: none;
}

// Applied by the engine for the duration of a capsule resize when `glassDuringMotion` is `freeze`.
// The highlight goes with the blur: without anything blurred behind it, it reads as a smear.
.tab-bar__bar--frozen .tab-bar__glass {
  background: var(--tb-glass-frozen-bg);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  box-shadow: inset 0 0 0 0.5px rgba(255, 255, 255, 0.45);
}

.tab-bar__pill {
  position: absolute;
  top: var(--tb-pill-inset);
  bottom: var(--tb-pill-inset);
  left: 0;
  border-radius: var(--tb-pill-radius);
  background: var(--tb-pill-bg);
  box-shadow: var(--tb-pill-shadow);
  // Main-axis scaling has to grow from the leading edge, which is where the engine anchors it.
  transform-origin: 0 50%;
  pointer-events: none;
}

.tab-bar--plain .tab-bar__pill {
  background: transparent;
  box-shadow: none;
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

.tab-bar__items {
  position: relative;
  display: flex;
  align-items: stretch;
  height: 100%;
  min-height: var(--tb-height);
}

.tab-bar__items--scrubbable {
  touch-action: pan-y pinch-zoom;
  user-select: none;
  -webkit-user-select: none;
}

.tab-bar--vertical .tab-bar__items--scrubbable {
  touch-action: pan-x pinch-zoom;
}

.tab-bar__item {
  position: relative;
  display: flex;
  flex: 1 1 0;
  min-width: 0;
  min-height: 44px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 2px;
  margin: 0;
  padding: 4px 6px;
  border: 0;
  background: none;
  color: var(--tb-color);
  font: inherit;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  outline-offset: -3px;

  &--scrub-target {
    border-radius: var(--tb-pill-radius);
    background: color-mix(in srgb, var(--tb-color-active) 14%, transparent);
  }

  &[aria-selected='true'] {
    color: var(--tb-color-active);
  }

  &:disabled {
    cursor: default;
    opacity: 0.4;
  }
}

.tab-bar--auto-width {
  .tab-bar__items {
    justify-content: space-evenly;
  }

  .tab-bar__item {
    flex: 0 0 auto;
    padding: 4px 14px;
  }
}

.tab-bar__icon {
  position: relative;
  display: inline-grid;
  place-items: center;
  line-height: 0;
}

.tab-bar__glyph {
  grid-area: 1 / 1;
  transition: opacity var(--tb-icon-fade) ease;
}

.tab-bar__glyph--active {
  opacity: 0;
}

[aria-selected='true'] {
  .tab-bar__glyph--idle {
    opacity: 0;
  }

  .tab-bar__glyph--active {
    opacity: 1;
  }
}

.tab-bar__badge {
  position: absolute;
  top: -2px;
  left: 60%;
  min-width: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--tb-badge-bg, #ff3b30);
  color: var(--tb-badge-color, #fff);
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}

.tab-bar__label {
  max-width: 100%;
  overflow: hidden;
  font-size: var(--tb-label-size);
  line-height: 1.2;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.tab-bar__ghosts {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

.tab-bar__search {
  position: absolute;
  inset: var(--tb-pill-inset);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border-radius: var(--tb-pill-radius);
  background: var(--tb-pill-bg);
  box-shadow: var(--tb-pill-shadow);
  opacity: 0;
  visibility: hidden;
}

.tab-bar__search-icon {
  flex: none;
  color: var(--tb-color);
}

.tab-bar__search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: none;
  color: inherit;
  font: inherit;
  outline: none;

  // Safari renders its own clear button on type=search and it fights the close button.
  &::-webkit-search-cancel-button {
    display: none;
  }
}

.tab-bar__search-close {
  display: flex;
  flex: none;
  align-items: center;
  padding: 4px;
  border: 0;
  background: none;
  color: var(--tb-color);
  cursor: pointer;
}

// ---------------------------------------------------------------------------
// Vertical rail
// ---------------------------------------------------------------------------

.tab-bar--vertical {
  top: 0;
  right: auto;
  align-items: center;
  justify-content: flex-start;

  .tab-bar__bar {
    width: var(--tb-rail-width);
    max-width: none;
    min-height: 0;
    height: auto;
  }

  .tab-bar__shadow,
  .tab-bar__glass {
    top: 0;
    right: 0;
    bottom: auto;
    left: 0;
  }

  .tab-bar__pill {
    top: 0;
    right: var(--tb-pill-inset);
    bottom: auto;
    left: var(--tb-pill-inset);
    transform-origin: 50% 0;
  }

  .tab-bar__items {
    flex-direction: column;
    min-height: 0;
  }

  .tab-bar__item {
    min-height: 56px;
    padding: 10px 6px;
  }
}

.tab-bar--vertical.tab-bar--floating {
  padding-bottom: var(--tb-gap);
}

// ---------------------------------------------------------------------------
// States and themes
// ---------------------------------------------------------------------------

.tab-bar--disabled .tab-bar__bar {
  pointer-events: none;
  opacity: 0.55;
}

.tab-bar--minimized .tab-bar__item {
  cursor: pointer;
}

.body--dark .tab-bar {
  --tb-glass-bg: rgba(28, 28, 30, 0.6);
  --tb-glass-frozen-bg: rgba(28, 28, 30, 0.94);
  --tb-glass-edge: rgba(255, 255, 255, 0.16);
  --tb-shadow: 0 10px 30px rgba(0, 0, 0, 0.5);
  --tb-pill-bg: rgba(118, 118, 128, 0.36);
  --tb-pill-shadow: none;
  --tb-color: rgba(255, 255, 255, 0.55);
  --tb-color-active: #0a84ff;
}

.body--dark .tab-bar--glass .tab-bar__glass {
  box-shadow:
    inset 0 0.5px 0 var(--tb-glass-edge),
    inset 0 -0.5px 0 rgba(0, 0, 0, 0.4),
    inset 0 0 0 0.5px rgba(255, 255, 255, 0.1);
}

@media (prefers-reduced-motion: reduce) {
  .tab-bar__glyph {
    transition: none;
  }
}
</style>
