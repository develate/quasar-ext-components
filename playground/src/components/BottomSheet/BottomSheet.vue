<template>
  <Teleport :to="teleportTo" :disabled="!modal">
    <div
      v-if="rendered"
      ref="root"
      class="bottom-sheet"
      :class="{
        'bottom-sheet--modal': modal,
        'bottom-sheet--dragging': dragging,
        'bottom-sheet--open': modelValue,
      }"
    >
      <div
        v-if="modal"
        class="bottom-sheet__scrim"
        data-bs-scrim
        aria-hidden="true"
        @pointerdown="onScrimDown"
        @click="onScrimClick"
      />

      <div class="bottom-sheet__frame" data-bs-frame>
        <div
          class="bottom-sheet__sheet"
          data-bs-sheet
          :role="modal ? 'dialog' : 'group'"
          :aria-modal="modal ? 'true' : undefined"
          :aria-label="ariaLabel"
          :aria-labelledby="ariaLabelledby"
          tabindex="-1"
        >
          <div class="bottom-sheet__grab" data-bs-grab>
            <slot name="handle" :step="stepName" :index="stepIndex">
              <div
                class="bottom-sheet__handle"
                role="slider"
                tabindex="0"
                aria-orientation="vertical"
                :aria-label="handleLabel"
                :aria-valuemin="0"
                :aria-valuemax="Math.max(0, snapCount - 1)"
                :aria-valuenow="stepIndex"
                :aria-valuetext="stepName ?? ''"
                @keydown="onHandleKeydown"
              >
                <span class="bottom-sheet__grip" aria-hidden="true" />
              </div>
            </slot>
          </div>

          <div v-if="$slots.header" class="bottom-sheet__header" data-bs-header>
            <slot name="header" />
          </div>

          <div class="bottom-sheet__scroll" data-bs-scroll>
            <div class="bottom-sheet__content" data-bs-content>
              <slot :step="stepName" :index="stepIndex" />
              <slot
                v-if="stepName !== undefined"
                :name="stepName"
                :step="stepName"
                :index="stepIndex"
              />
            </div>
          </div>

          <div v-if="$slots.footer" class="bottom-sheet__footer" data-bs-footer>
            <slot name="footer" />
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script lang="ts">
// Shared across every instance: nested modal sheets must agree on Escape ordering, z-index and the
// single document scroll lock rather than each maintaining an isolated stack.
const openModals: symbol[] = [];
let bodyLockCount = 0;
let savedHtmlOverflow = '';
let savedBodyPaddingRight = '';
</script>

<script setup lang="ts">
/**
 * BottomSheet - an iOS-style interactive sheet with named detents.
 *
 * Vue owns structure and slot changes; the closure engine owns every drag pixel. Named step slots
 * switch when a release starts, while the scroller remains sized for the tallest detent until the
 * spring settles. That reveals the target content during growth without introducing layout work
 * into pointermove.
 *
 * Once rendered, the root stays in the DOM. Closed means translated below the clipping root plus
 * visibility:hidden/inert/pointer-events:none, never display:none or content-visibility. Keeping
 * layout alive preserves scrollTop, content measurement and observer ordering across Teleport.
 * `lazy` only defers this first render until the first open.
 *
 * The root must have a definite-height positioned parent in inline mode. The sheet itself always
 * fills the frame and visible height is produced exclusively through translateY. The frame is an
 * inset clipping box: with per-step margins it is what detaches the sheet from the container edges
 * and rounds the bottom corners a translated sheet could never show by itself.
 *
 * Mobile keyboards are intentionally not tracked: 100dvh does not follow every virtual-keyboard
 * implementation. Apps that need that policy can listen to visualViewport resize/scroll and call
 * the exposed remeasure() method.
 */
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  useSlots,
  useTemplateRef,
  watch,
} from 'vue';
import type { BottomSheetEmits, BottomSheetEngineConfig, BottomSheetExpose } from './types';
import type { BottomSheetPart, BottomSheetProps } from './types';
import { useBottomSheetEngine } from './useBottomSheetEngine';

defineOptions({ name: 'BottomSheet' });

const props = withDefaults(defineProps<BottomSheetProps>(), {
  snapPoints: () => [{ name: 'full', height: 0.9 }],
  modal: false,
  teleportTo: 'body',
  lazy: false,
  scrimOpacity: 0.4,
  scrimClose: true,
  escClose: true,
  lockBodyScroll: true,
  dismissible: false,
  dismissRatio: 0.5,
  stiffness: 400,
  damping: 38,
  mass: 1,
  maxDuration: 900,
  velocityThreshold: 0.35,
  projectionMs: 300,
  lockThreshold: 8,
  overscrollTop: 72,
  overscrollBottom: 56,
  maxHeightFraction: 1,
  mouse: true,
  blurOnDrag: true,
  disabled: false,
  handleLabel: 'Resize sheet',
});

const emit = defineEmits<BottomSheetEmits>();
const slots = useSlots();
const rootEl = useTemplateRef<HTMLElement>('root');

/** These are the only reactive values touched by gesture lifecycle callbacks. */
const dragging = shallowRef(false);
const stepIndex = shallowRef(0);
const rendered = shallowRef(!props.lazy || props.modelValue);

let mountedRoot: HTMLElement | null = null;
let imperativeChange = false;

function getConfig(): BottomSheetEngineConfig {
  return {
    snapPoints: props.snapPoints,
    scrimOpacity: props.scrimOpacity,
    dismissible: props.dismissible,
    dismissRatio: props.dismissRatio,
    stiffness: props.stiffness,
    damping: props.damping,
    mass: props.mass,
    maxDuration: props.maxDuration,
    velocityThreshold: props.velocityThreshold,
    projectionMs: props.projectionMs,
    lockThreshold: props.lockThreshold,
    overscrollTop: props.overscrollTop,
    overscrollBottom: props.overscrollBottom,
    maxHeightFraction: props.maxHeightFraction,
    mouse: props.mouse,
    blurOnDrag: props.blurOnDrag,
    disabled: props.disabled,
    progressFn: props.progressFn,
  };
}

/** `:scope >` prevents a nested BottomSheet's data attributes from being mistaken for ours. */
function getPart(part: BottomSheetPart): HTMLElement | null {
  const root = rootEl.value;
  if (root === null) return null;
  if (part === 'frame' || part === 'scrim') {
    return root.querySelector<HTMLElement>(`:scope > [data-bs-${part}]`);
  }
  const frame = root.querySelector<HTMLElement>(':scope > [data-bs-frame]');
  if (frame === null) return null;
  const sheet = frame.querySelector<HTMLElement>(':scope > [data-bs-sheet]');
  if (part === 'sheet') return sheet;
  if (sheet === null) return null;
  if (part === 'content') {
    return sheet.querySelector<HTMLElement>(':scope > [data-bs-scroll] > [data-bs-content]');
  }
  return sheet.querySelector<HTMLElement>(`:scope > [data-bs-${part}]`);
}

const engine = useBottomSheetEngine({
  getConfig,
  isOpen: () => props.modelValue,
  getStep: () => props.step,
  getPart,
  onDraggingChange: (value) => {
    dragging.value = value;
  },
  onGestureStart: () => emit('drag-start'),
  onGestureEnd: (result) => emit('drag-end', result),
  onStepCommit: (name, index) => {
    stepIndex.value = index;
    emit('update:step', name, index);
  },
  onDismiss: () => emit('update:modelValue', false),
});

const stepName = computed(() => {
  // stepIndex is read to make the engine's getter-backed value reactive to a step commit.
  void stepIndex.value;
  return engine.getStepName() ?? props.step;
});
const snapCount = computed(() => engine.getSnapHeights().length || props.snapPoints.length);

function mountEngine(): void {
  const root = rootEl.value;
  if (root === null || root === mountedRoot) return;
  if (mountedRoot !== null) engine.destroy();
  mountedRoot = root;
  engine.mount(root);
  stepIndex.value = engine.getStepIndex();

  if (import.meta.env.DEV) {
    if (root.clientHeight === 0) {
      console.warn(
        '[BottomSheet] the root has zero height, so no snap point can be visible. Give its ' +
          'parent a definite height or use the modal prop.',
      );
    }
    const parent = root.parentElement;
    if (!props.modal && parent !== null && getComputedStyle(parent).position === 'static') {
      console.warn(
        '[BottomSheet] inline mode needs a positioned parent because the sheet root is absolute. ' +
          'Add class="relative-position" to the parent or use the modal prop.',
      );
    }
    const contentSnap = props.snapPoints.some((point) => point.height === 'content');
    const namedStepSlot = props.snapPoints.some((point) => slots[point.name] !== undefined);
    const sideMargin = props.snapPoints.some(
      (point) =>
        point.margin?.x !== undefined ||
        point.margin?.left !== undefined ||
        point.margin?.right !== undefined,
    );
    if (contentSnap && sideMargin) {
      console.warn(
        '[BottomSheet] a `content` snap is combined with horizontal margins. Content is measured ' +
          'at the width the sheet currently has, so a step whose margins differ from the measured ' +
          'one can resolve to a height its own content does not need.',
      );
    }
    if (contentSnap && namedStepSlot) {
      console.warn(
        '[BottomSheet] a `content` snap is combined with per-step slots. Since named content swaps ' +
          'at release start, its measured height can change during the transition; put stable ' +
          'sizing content in the default slot.',
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Modal focus, inert and body-scroll management
// ---------------------------------------------------------------------------

const modalToken = Symbol('BottomSheet modal');
let modalActive = false;
let ownsBodyLock = false;
let previousFocus: HTMLElement | null = null;
let inertedElements: HTMLElement[] = [];
let scrimPointerDown = false;

function isTopModal(): boolean {
  return openModals[openModals.length - 1] === modalToken;
}

function inertTheRest(): void {
  const root = rootEl.value;
  if (root === null) return;
  inertedElements = [];
  for (const candidate of document.body.children) {
    if (!(candidate instanceof HTMLElement) || candidate === root || candidate.contains(root)) {
      continue;
    }
    // Never take ownership of pre-existing inert state, e.g. from an enclosing QDialog.
    if (candidate.hasAttribute('inert')) continue;
    candidate.setAttribute('inert', '');
    inertedElements.push(candidate);
  }
}

function restoreInert(): void {
  for (const element of inertedElements) element.removeAttribute('inert');
  inertedElements = [];
}

function lockBody(): void {
  if (!props.lockBodyScroll || ownsBodyLock) return;
  if (bodyLockCount === 0) {
    savedHtmlOverflow = document.documentElement.style.overflow;
    savedBodyPaddingRight = document.body.style.paddingRight;
    const gap = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
    const currentPadding = Number.parseFloat(getComputedStyle(document.body).paddingRight) || 0;
    document.documentElement.style.overflow = 'hidden';
    if (gap > 0) document.body.style.paddingRight = `${currentPadding + gap}px`;
    // Do not use position:fixed on body: it loses scroll position, fights the virtual keyboard and
    // doubles up badly with Quasar dialogs that already own their scroll lock.
  }
  bodyLockCount += 1;
  ownsBodyLock = true;
}

function unlockBody(): void {
  if (!ownsBodyLock || bodyLockCount === 0) return;
  ownsBodyLock = false;
  bodyLockCount -= 1;
  if (bodyLockCount !== 0) return;
  document.documentElement.style.overflow = savedHtmlOverflow;
  document.body.style.paddingRight = savedBodyPaddingRight;
}

const TABBABLE =
  'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),' +
  'textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function tabbables(): HTMLElement[] {
  const sheet = getPart('sheet');
  if (sheet === null) return [];
  return Array.from(sheet.querySelectorAll<HTMLElement>(TABBABLE)).filter(
    (element) => !element.hasAttribute('inert') && element.getClientRects().length > 0,
  );
}

async function activateModal(): Promise<void> {
  if (!props.modal || !props.modelValue || modalActive) return;
  modalActive = true;
  openModals.push(modalToken);
  const root = rootEl.value;
  if (root !== null) root.style.zIndex = `${6000 + openModals.length - 1}`;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  // Quasar buttons may temporarily focus their internal q-focus-helper span. Store the nearest
  // tabbable ancestor so restoring focus returns to the actual opener instead of a helper node.
  previousFocus = active?.matches(TABBABLE) === true ? active : (active?.closest(TABBABLE) ?? null);
  inertTheRest();
  lockBody();
  document.addEventListener('keydown', onDocumentKeydown, { capture: true });

  await nextTick();
  if (!modalActive || !isTopModal()) return;
  const sheet = getPart('sheet');
  let target: HTMLElement | null = null;
  if (sheet !== null && props.initialFocus !== undefined) {
    try {
      target = sheet.querySelector<HTMLElement>(props.initialFocus);
    } catch {
      if (import.meta.env.DEV) {
        console.warn(`[BottomSheet] initialFocus is not a valid selector: ${props.initialFocus}`);
      }
    }
  }
  target ??= tabbables()[0] ?? sheet;
  target?.focus({ preventScroll: true });
}

function deactivateModal(): void {
  if (!modalActive) return;
  modalActive = false;
  const index = openModals.lastIndexOf(modalToken);
  if (index >= 0) openModals.splice(index, 1);
  document.removeEventListener('keydown', onDocumentKeydown, { capture: true });
  restoreInert();
  unlockBody();
  previousFocus?.focus({ preventScroll: true });
  previousFocus = null;
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (!modalActive || !isTopModal()) return;
  if (event.key === 'Escape' && props.escClose) {
    event.preventDefault();
    void close();
    return;
  }
  if (event.key !== 'Tab') return;
  const items = tabbables();
  if (items.length === 0) {
    event.preventDefault();
    getPart('sheet')?.focus({ preventScroll: true });
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  if (first === undefined || last === undefined) return;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus({ preventScroll: true });
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

function onScrimDown(event: PointerEvent): void {
  scrimPointerDown = event.target === event.currentTarget;
}

function onScrimClick(event: MouseEvent): void {
  const startedHere = scrimPointerDown;
  scrimPointerDown = false;
  if (startedHere && event.target === event.currentTarget && props.scrimClose && isTopModal()) {
    void close();
  }
}

// ---------------------------------------------------------------------------
// Keyboard and public API
// ---------------------------------------------------------------------------

function onHandleKeydown(event: KeyboardEvent): void {
  let handled = true;
  switch (event.key) {
    case 'ArrowUp':
    case 'PageUp':
      void engine.stepBy(1);
      break;
    case 'ArrowDown':
    case 'PageDown':
      if (stepIndex.value === 0 && props.dismissible) void close();
      else void engine.stepBy(-1);
      break;
    case 'Home':
      void engine.stepBy(-Number.MAX_SAFE_INTEGER);
      break;
    case 'End':
      void engine.stepBy(Number.MAX_SAFE_INTEGER);
      break;
    case 'Enter':
    case ' ':
      void engine.stepBy(
        stepIndex.value === 0 ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER,
      );
      break;
    case 'Escape':
      void close();
      break;
    default:
      handled = false;
  }
  if (handled) event.preventDefault();
}

async function ensureRendered(): Promise<void> {
  if (!rendered.value) {
    rendered.value = true;
    await nextTick();
  }
  mountEngine();
}

async function open(name?: string): Promise<void> {
  imperativeChange = true;
  await ensureRendered();
  if (!props.modelValue) {
    emit('update:modelValue', true);
    await nextTick();
  }
  if (props.modal) await activateModal();
  await engine.openTo(name);
  stepIndex.value = engine.getStepIndex();
  imperativeChange = false;
}

async function close(): Promise<void> {
  imperativeChange = true;
  await engine.close();
  deactivateModal();
  imperativeChange = false;
}

async function snapTo(name: string): Promise<boolean> {
  imperativeChange = true;
  const result = await engine.snapTo(name);
  imperativeChange = false;
  return result;
}

function remeasure(): void {
  engine.remeasure();
  stepIndex.value = engine.getStepIndex();
}

watch(
  () => rendered.value,
  (value) => {
    if (!value) return;
    mountEngine();
    engine.onModelChange();
    if (props.modal && props.modelValue) void activateModal();
  },
  { flush: 'post' },
);

watch(
  () => [props.modelValue, props.step] as const,
  ([openValue], [previousOpen]) => {
    if (openValue && !rendered.value) {
      rendered.value = true;
      return;
    }
    if (!imperativeChange) engine.onModelChange();
    stepIndex.value = engine.getStepIndex();
    if (!props.modal) return;
    if (openValue) void activateModal();
    else if (previousOpen) deactivateModal();
  },
  { flush: 'post' },
);

watch(
  () => props.modal,
  async (value) => {
    await nextTick();
    if (value && props.modelValue) await activateModal();
    else deactivateModal();
    engine.remeasure();
  },
  { flush: 'post' },
);

onMounted(() => {
  if (!rendered.value) return;
  mountEngine();
  engine.onModelChange();
  stepIndex.value = engine.getStepIndex();
  if (props.modal && props.modelValue) void activateModal();
});

onBeforeUnmount(() => {
  deactivateModal();
  engine.destroy();
  mountedRoot = null;
});

defineExpose<BottomSheetExpose>({
  open,
  close,
  snapTo,
  remeasure,
  get step() {
    return engine.getStepName();
  },
  get stepIndex() {
    return engine.getStepIndex();
  },
  get isDragging() {
    return engine.isDragging();
  },
  get isAnimating() {
    return engine.isAnimating();
  },
  get snapHeights() {
    return engine.getSnapHeights();
  },
});
</script>

<style lang="scss" scoped>
.bottom-sheet {
  position: absolute;
  inset: 0;
  min-height: 0;
  overflow: hidden;
  pointer-events: none;
  overscroll-behavior: none;

  &--modal {
    position: fixed;
    inset: 0;
    height: 100dvh;
    z-index: 6000;
  }

  &__scrim {
    position: absolute;
    inset: 0;
    opacity: 0;
    pointer-events: auto;
    background: var(--bs-scrim-color, #000);
    touch-action: none;
    overscroll-behavior: none;
  }

  /**
   * The clipping box that produces a step's margins. Insetting the sheet itself could not work: it
   * is translated down to shrink, so its own bottom edge is always below the container. The frame
   * stays put, and the sheet's bottom edge is whatever the frame lets through.
   *
   * Because it clips, a sheet shadow cannot cross into the margin: a floating step reads as
   * elevated through the scrim and its own surface, not through a drop shadow beside it.
   */
  &__frame {
    position: absolute;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
  }

  &__sheet {
    position: absolute;
    right: 0;
    bottom: 0;
    left: 0;
    height: 100%;
    display: flex;
    flex-direction: column;
    min-height: 0;
    overflow: hidden;
    pointer-events: auto;
    // `strict`/`size` containment zeroes intrinsic size and destroys scroller measurements.
    contain: layout paint style;
    background: var(--bs-sheet-bg, #fff);
    border-radius: var(--bs-radius, 16px) var(--bs-radius, 16px) 0 0;
    box-shadow: var(--bs-shadow, 0 -8px 24px rgba(0, 0, 0, 0.18));
    will-change: auto;
    touch-action: none;
  }

  &__grab {
    flex: none;
    display: flex;
    justify-content: center;
    padding: 8px 0 4px;
  }

  &__handle {
    display: flex;
    min-width: 44px;
    min-height: 44px;
    align-items: center;
    justify-content: center;
    padding: 12px 16px;
    cursor: grab;
    outline-offset: -2px;
  }

  &__grip {
    width: 36px;
    height: 4px;
    border-radius: 2px;
    background: var(--bs-handle-color, rgba(0, 0, 0, 0.24));
  }

  &__header,
  &__footer {
    flex: none;
  }

  &__scroll {
    flex: none;
    overflow-y: auto;
    overflow-x: hidden;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    touch-action: pan-y;
  }

  &__content {
    padding-bottom: max(env(safe-area-inset-bottom, 0px), var(--bs-content-pad, 8px));
  }

  &--dragging {
    user-select: none;
    -webkit-user-select: none;

    .bottom-sheet__scroll {
      pointer-events: none;
    }

    :deep(img) {
      -webkit-user-drag: none;
    }
  }
}

.body--dark .bottom-sheet__sheet {
  background: var(--bs-sheet-bg, #1d1d1d);
}

.body--dark .bottom-sheet__grip {
  background: var(--bs-handle-color, rgba(255, 255, 255, 0.3));
}
</style>
