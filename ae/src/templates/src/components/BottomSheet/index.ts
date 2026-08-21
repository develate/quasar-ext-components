export { default as BottomSheet } from './BottomSheet.vue';
// Re-exported for backwards compatibility: the spring now lives at `src/components/spring.ts`
// because TabBar needs the same sampled-easing machinery.
export { springEasing, supportsLinearSpringEasing } from '../spring';
export { useBottomSheetEngine } from './useBottomSheetEngine';
export type { SpringEasing, SpringSpec } from '../spring';
export type {
  BottomSheetEmits,
  BottomSheetEngine,
  BottomSheetEngineConfig,
  BottomSheetEngineOptions,
  BottomSheetExpose,
  BottomSheetFrame,
  BottomSheetHeight,
  BottomSheetLength,
  BottomSheetMargin,
  BottomSheetPart,
  BottomSheetProps,
  BottomSheetSnap,
  BottomSheetSnapPoint,
} from './types';
