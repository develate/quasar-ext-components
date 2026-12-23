<template>
  <div
    ref="root"
    class="pop-gesture"
    :class="{
      'pop-gesture--fullscreen': fullscreen,
      'pop-gesture--dragging': dragging,
      'pop-gesture--rtl': $q.lang.rtl,
    }"
    role="group"
  >
    <div
      v-for="panel in panels"
      :key="panel.key"
      :ref="(el) => bindPanel(panel.key, el)"
      class="pop-gesture__panel"
      data-pg-panel
    >
      <div v-if="shadow" class="pop-gesture__shadow" data-pg-shadow aria-hidden="true" />

      <div v-if="scroller" class="pop-gesture__body" data-pg-scroll>
        <slot :step="panel.step" :index="panel.index" :is-top="panel.isTop" />
      </div>
      <slot v-else :step="panel.step" :index="panel.index" :is-top="panel.isTop" />

      <div class="pop-gesture__dim" data-pg-dim aria-hidden="true" />
    </div>
  </div>
</template>

<script setup lang="ts" generic="TStep">
/**
 * PopGesture - an iOS-style interactive back-swipe over a stack of panels.
 *
 * Vue owns the stack (which panels exist), the engine owns the pixels (the transform/opacity of at
 * most three elements). They do not talk during a drag: a frame is three inline style writes with
 * zero reactivity, zero layout reads and zero re-renders.
 *
 * Sizing: the root fills its parent in both axes and the panels are absolutely stacked, so the
 * PARENT must give it a definite height. In a flex parent, add `class="col"` (Quasar) or
 * `style="flex: 1"`; the root's own `min-height: 0` then keeps the per-panel scrollers working.
 *
 * `history` caveats:
 *  1. vue-router coexistence. The router stamps `{ back, current, forward, position, scroll }` into
 *     `history.state` and keys scroll restoration off `position`. We spread that state and bump
 *     `position`, but interleaving our entries with the router's is not supported by either side -
 *     router `back()`/`forward()` may skip a level. If the stack is route-shaped, drive
 *     `modelValue` from route params and leave `history` off. The prop exists for in-page stacks
 *     (a settings drawer, a picker) where the Android back button should simply work.
 *  2. iOS Safari. In a normal tab the OS handles the edge swipe before the page sees a touch and
 *     nothing on the web platform reliably suppresses it, so `edgeWidth: 24` is often hijacked -
 *     prefer `fullWidth` (or a larger `edgeWidth`) there. With `history: true` the OS swipe also
 *     fires `popstate` after its own page transition, giving a visible double animation, so prefer
 *     `history: false` on iOS Safari. Installed as a PWA (`display: standalone`) or inside a
 *     Capacitor WebView there is no OS edge swipe and the component behaves exactly as designed.
 *
 * The swipe is an enhancement, never the only affordance: covered panels are `inert`, and
 * consumers must also render a visible back control.
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { useQuasar } from 'quasar';
import type {
  PopGestureEngineConfig,
  PopGestureExpose,
  PopGestureKey,
  PopGestureProps,
} from './types';
import { usePopGestureEngine } from './usePopGestureEngine';

defineOptions({ name: 'PopGesture' });

const props = withDefaults(defineProps<PopGestureProps<TStep>>(), {
  edgeWidth: 24,
  fullWidth: false,
  mouse: false,
  blurOnDrag: true,
  history: false,
  parallax: 0.3,
  dimOpacity: 0.16,
  shadow: true,
  duration: 420,
  easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
  commitThreshold: 0.5,
  velocityThreshold: 0.35,
  lockThreshold: 8,
  fullscreen: false,
  disabled: false,
  scroller: true,
});

const emit = defineEmits<{
  'update:modelValue': [stack: TStep[]];
  pop: [step: TStep, index: number];
  push: [step: TStep, index: number];
  'gesture-start': [];
  'gesture-end': [committed: boolean];
}>();

const $q = useQuasar();
const rootEl = useTemplateRef<HTMLElement>('root');

/** The only reactive state a gesture touches: flips twice per gesture, drives one class. */
const dragging = shallowRef(false);

/** Plain, non-reactive element registry. A ref([]) here would make every panel a dependency. */
const panelEls = new Map<PopGestureKey, HTMLElement>();

function keyOf(step: TStep, index: number): PopGestureKey {
  const custom = props.stepKey?.(step, index);
  if (custom !== undefined) return custom;
  if (step !== null && typeof step === 'object') {
    const record = step as Record<string, unknown>;
    const id = record.id ?? record.key;
    if (typeof id === 'string' || typeof id === 'number') return id;
  }
  return index;
}

interface PanelEntry {
  key: PopGestureKey;
  step: TStep;
  index: number;
  isTop: boolean;
}

const panels = computed<PanelEntry[]>(() => {
  const last = props.modelValue.length - 1;
  return props.modelValue.map((step, index) => ({
    key: keyOf(step, index),
    step,
    index,
    isTop: index === last,
  }));
});

function getConfig(): PopGestureEngineConfig {
  return {
    edgeWidth: props.edgeWidth,
    fullWidth: props.fullWidth,
    mouse: props.mouse,
    blurOnDrag: props.blurOnDrag,
    parallax: props.parallax,
    dimOpacity: props.dimOpacity,
    duration: props.duration,
    easing: props.easing,
    commitThreshold: props.commitThreshold,
    velocityThreshold: props.velocityThreshold,
    lockThreshold: props.lockThreshold,
    disabled: props.disabled,
    progressFn: props.progressFn,
  };
}

// ---------------------------------------------------------------------------
// History integration
// ---------------------------------------------------------------------------

const instanceId = `pg-${Math.random().toString(36).slice(2, 10)}`;
/** How many history entries this instance owns and is responsible for unwinding. */
let ownedEntries = 0;
/** A counter, not a boolean: history.back() is async and rapid pops must not desync. */
let suppressPopState = 0;
/** Set while unwinding a pop that the browser already performed. */
let popCameFromHistory = false;

function pushHistory(): void {
  if (!props.history) return;
  const previous = (window.history.state ?? {}) as Record<string, unknown>;
  const state: Record<string, unknown> = {
    ...previous,
    popGesture: { id: instanceId, depth: props.modelValue.length },
  };
  if (typeof previous.position === 'number') state.position = previous.position + 1;
  window.history.pushState(state, '');
  ownedEntries += 1;
}

function consumeHistoryEntry(): void {
  if (!props.history || ownedEntries === 0) return;
  ownedEntries -= 1;
  suppressPopState += 1;
  window.history.back();
}

function onPopState(): void {
  if (suppressPopState > 0) {
    suppressPopState -= 1;
    return;
  }
  if (ownedEntries === 0) return;
  ownedEntries -= 1;
  void enqueue(async () => {
    popCameFromHistory = true;
    const ok = await engine.pop();
    popCameFromHistory = false;
    return ok;
  });
}

// ---------------------------------------------------------------------------
// Engine wiring
// ---------------------------------------------------------------------------

const engine = usePopGestureEngine({
  getKeys: () => panels.value.map((panel) => panel.key),
  getPanel: (key) => panelEls.get(key) ?? null,
  getConfig,
  isRtl: () => $q.lang.rtl,
  onDraggingChange: (value) => {
    dragging.value = value;
  },
  onGestureStart: () => emit('gesture-start'),
  onGestureEnd: (committed) => emit('gesture-end', committed),
  onCommitPop: () => {
    const stack = props.modelValue;
    const step = stack.length >= 1 ? stack[stack.length - 1] : undefined;
    if (step !== undefined) emit('pop', step, stack.length - 1);
    emit('update:modelValue', stack.slice(0, -1));
    if (popCameFromHistory) popCameFromHistory = false;
    else consumeHistoryEntry();
  },
});

function bindPanel(key: PopGestureKey, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLElement) {
    panelEls.set(key, el);
    const scroller = el.querySelector<HTMLElement>(':scope > [data-pg-scroll]');
    // Vue runs :ref callbacks during the patch, so this restore happens before paint.
    if (scroller !== null) engine.restoreScroll(key, scroller);
    engine.park();
  } else {
    panelEls.delete(key);
  }
}

// Programmatic transitions are serialised: three synchronous push() calls would otherwise all
// derive their next stack from the same not-yet-updated modelValue and only the last would land.
let opChain: Promise<unknown> = Promise.resolve();

function enqueue<T>(op: () => Promise<T>): Promise<T> {
  const next = opChain.then(op, op);
  opChain = next.catch(() => undefined);
  return next;
}

function push(step: TStep): Promise<void> {
  return enqueue(async () => {
    const next = [...props.modelValue, step];
    emit('push', step, next.length - 1);
    emit('update:modelValue', next);
    await nextTick();
    if (props.modelValue.length !== next.length) {
      // Nothing was mounted, so there is nothing to animate and no history entry to own.
      if (import.meta.env.DEV) {
        console.warn(
          '[PopGesture] push() had no effect: the parent did not apply the emitted ' +
            'update:modelValue. Bind the stack with v-model.',
        );
      }
      return;
    }
    pushHistory();
    await engine.enter();
  });
}

function pop(): Promise<boolean> {
  return enqueue(() => engine.pop());
}

function clearScrollMemory(key?: PopGestureKey): void {
  engine.clearScrollMemory(key);
}

// The length watcher is what re-parks after any stack change the engine did not make itself.
// flush: 'post' means it runs after the DOM patch and still before paint.
watch(
  () => props.modelValue.length,
  () => engine.onStackChange(),
  { flush: 'post' },
);

onMounted(() => {
  const el = rootEl.value;
  if (el === null) return;
  engine.mount(el);
  engine.park();
  window.addEventListener('popstate', onPopState);

  if (import.meta.env.DEV && el.clientHeight === 0) {
    console.warn(
      '[PopGesture] the root has zero height, so nothing will be visible. The panels are ' +
        'absolutely stacked, so the PARENT must give this component a definite height - e.g. ' +
        'class="col" inside a flex column, or the fullscreen prop.',
    );
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('popstate', onPopState);
  // Listener is gone, so the resulting popstate cannot be misread; leave no orphan entries behind.
  if (ownedEntries > 0) {
    window.history.go(-ownedEntries);
    ownedEntries = 0;
  }
  engine.destroy();
});

defineExpose<PopGestureExpose<TStep>>({
  push,
  pop,
  get depth() {
    return props.modelValue.length;
  },
  get isAnimating() {
    return engine.isAnimating();
  },
  clearScrollMemory,
});
</script>

<style lang="scss" scoped>
.pop-gesture {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: clip; // Clips panels and shadows without letting iOS scroll the root on input focus.

  // Flex-child safety: a flex item's automatic minimum size is its content size, so in a `column`
  // parent it can refuse to shrink and let scrolling escape to the page. Measured here it is a
  // no-op - the panels are absolutely positioned, so the root has no in-flow content to grow to -
  // but it costs nothing and keeps that true if a consumer ever un-absolutes a panel.
  min-width: 0;
  min-height: 0;

  // Vertical scroll stays on the compositor until the axis locks to x; from that point the engine
  // freezes the dragged panel's scroller with overflow:hidden, because touch-action is latched at
  // touchstart and cannot be narrowed mid-gesture. Horizontal is delivered to us either way.
  touch-action: pan-y;
  // x: kills Chrome/Android swipe-navigation. y: once the engine has frozen the panel scroller, a
  // vertical drift must not chain out of the component and scroll the page instead.
  overscroll-behavior: contain;

  &--fullscreen {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100dvh; // NOT 100vh: that is the large viewport, so iOS Safari would hide the bottom
    z-index: 6000;
  }

  &--dragging {
    user-select: none;
    -webkit-user-select: none;

    .pop-gesture__body {
      pointer-events: none;
    }

    :deep(img) {
      -webkit-user-drag: none;
    }
  }

  &__panel {
    position: absolute;
    inset: 0;
    // layout paint style only. `contain: strict` / `size` would zero the intrinsic size, collapse
    // the inner scroller's scroll height and silently wipe every scroll position.
    contain: layout paint style;
    background: var(--pg-panel-bg, #fff);
    will-change: auto;
  }

  &__body {
    height: 100%;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain; // no pull-to-refresh, no scroll chaining
    -webkit-overflow-scrolling: touch;
  }

  // A dedicated element rather than a box-shadow: it travels with its parent panel, so it needs no
  // per-frame write and never repaints.
  &__shadow {
    position: absolute;
    top: 0;
    bottom: 0;
    left: -24px;
    width: 24px;
    pointer-events: none;
    background: linear-gradient(to left, rgba(0, 0, 0, 0.18), rgba(0, 0, 0, 0));
  }

  &__dim {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: #000;
    opacity: 0;
  }

  &--rtl &__shadow {
    left: auto;
    right: -24px;
    transform: scaleX(-1);
  }
}

.body--dark .pop-gesture__panel {
  background: var(--pg-panel-bg, #121212);
}
</style>
