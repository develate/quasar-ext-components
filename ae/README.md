# @develate/quasar-ext-components

This package is a Quasar App Extension that copies app-owned Vue components into
the host project during installation. It currently provides:

- **BottomSheet** - named snap points with optional per-step margins and corner
  radii, inline or modal presentation, spring releases, scroll handoff, focus
  management, and accessibility support.
- **PopGesture** - interactive back-swipe navigation over a stack of panels.
- **TabBar** - an iOS 26 "Liquid Glass" tab bar with FLIP morphs between item
  sets, a liquid selection pill, optional drag selection, scroll-driven
  minimize, a search morph, an overflow tab, and a vertical rail on wide
  viewports.

## Install

```bash
quasar ext add @develate/quasar-ext-components
```

The extension copies these paths into the host app:

```
src/components/BottomSheet/
src/components/PopGesture/
src/components/TabBar/
src/components/spring.ts
```

`spring.ts` is the shared sampled spring easing used by both BottomSheet and
TabBar, which is why it sits beside the folders instead of inside one of them.

Import components from the copied app files:

```ts
import { BottomSheet } from "@/components/BottomSheet";
import { PopGesture } from "@/components/PopGesture";
import { TabBar } from "@/components/TabBar";
```

Uninstalling removes all of the above and any edits made to those copied files:

```bash
quasar ext remove @develate/quasar-ext-components
```

## BottomSheet

```vue
<template>
  <div class="relative-position" style="height: 100dvh">
    <BottomSheet
      v-model="open"
      v-model:step="step"
      :snap-points="snapPoints"
      dismissible
    >
      <template #default="{ step: activeStep }">
        <div class="q-pa-md">Current step: {{ activeStep }}</div>
      </template>

      <template #full>
        <div class="q-pa-md">Content for the full detent.</div>
      </template>
    </BottomSheet>
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";

import { BottomSheet } from "@/components/BottomSheet";
import type { BottomSheetSnapPoint } from "@/components/BottomSheet";

const open = ref(true);
const step = ref("peek");
const snapPoints: readonly BottomSheetSnapPoint[] = [
  { name: "peek", height: 96, margin: { x: 28, bottom: 24 }, radius: 28 },
  { name: "half", height: "50%", margin: { x: 8, bottom: 10 }, radius: 20 },
  { name: "full", height: "92%", radius: 16 }
];
</script>
```

Inline mode requires a positioned parent with a definite height. Modal mode is
enabled with `modal`; it teleports to `teleportTo`, renders a scrim, handles
focus and Escape, and can lock document scrolling. Snap heights can be pixel
values, fractions between 0 and 1, percentages, `px` strings, or `"content"`.

A step may also carry a `margin` (`x`, `left`, `right`, `bottom`, `top`) and a
`radius`, given as pixels, `"NNpx"`, or a `"NN%"` of the container width for
horizontal lengths and its height for vertical ones. A step with a `bottom`
margin floats: it detaches from the container edge and rounds its bottom
corners, while a step without one stays flush and square. Both the insets and
the radii are interpolated between the two bracketing steps while the sheet
moves, so a step change morphs the shape rather than jumping it. `margin.top`
only caps how tall a step may resolve, behaving like a per-step
`maxHeightFraction`.

The gap is produced by an inset clipping box (`[data-bs-frame]`) between the
root and the sheet, because a sheet that is translated down can never show its
own bottom edge. That box clips, so the sheet's shadow does not spill into the
margin. When no step declares a margin or a radius, none of these writes
happen at all.

Resolved steps are sorted by position, bottom-most first, rather than by
height: with margins a short floating step can sit above a taller flush one, so
the step index, `getSnapHeights()` and `stepBy()` all follow the on-screen
order.

The full API is documented in the copied `BottomSheet.vue` SFC and
`types.ts`, including props, events, slots, accessibility options, the
`--bs-*` CSS custom properties, and the exposed `open()`, `close()`,
`snapTo()`, and `remeasure()` methods.

## PopGesture

PopGesture uses a stack supplied through `v-model` and exposes `push()` and
`pop()` methods. Its parent must have a definite height, and the UI should
also provide a visible back control because the gesture is an enhancement.
Once the swipe owns the finger the dragged panel's scroller is frozen for the
rest of the gesture, and `blurOnDrag` (on by default) drops the caret so the
virtual keyboard gets out of the way.

The root clips outgoing panels with `overflow: clip`. This keeps the panel
stack in place when iOS scrolls a focused input into view.

The swipe uses the final pointer position and velocity, even when the browser
delivers the first movement at release. A forward fling at `velocityThreshold`
(default `0.35` px/ms) pops the panel, and a reverse fling at that speed
cancels. Slower releases pop once progress exceeds `commitThreshold`
(default `0.5`, halfway across the panel). Both directions mirror in RTL.

## TabBar

```vue
<template>
  <div class="relative-position" style="height: 100dvh">
    <div id="feed" class="fit scroll"><!-- content --></div>

    <TabBar
      v-model="active"
      v-model:search="query"
      :items="items"
      scrubbable
      minimize
      scroll-target="#feed"
      aria-label="Main tabs"
    />
  </div>
</template>

<script setup lang="ts">
import { ref } from "vue";

import { TabBar } from "@/components/TabBar";
import type { TabBarItem } from "@/components/TabBar";

const active = ref("home");
const query = ref("");

const items: TabBarItem[] = [
  { name: "home", label: "Home", icon: "home", badge: 3 },
  { name: "browse", label: "Browse", icon: "explore" },
  { name: "search", label: "Search", icon: "search", role: "search" },
  { name: "profile", label: "Profile", icon: "person" }
];
</script>
```

The bar is absolutely positioned and needs a positioned parent with a definite
height; `fixed` pins it to the viewport instead. `items` is watched by
reference, so a morph requires a new array. An item with `role: 'search'`
morphs the bar into a search field, `minimize` collapses it while
`scrollTarget` is scrolled down, `maxVisible` folds the tail into an overflow
tab, and `orientation: 'auto'` becomes a vertical rail past `sidebarAt`.

`scrubbable` is off by default. Enable it to press an enabled tab and drag
across the expanded bar or rail. Each enabled tab highlights under the
pointer. Releasing focuses and activates that tab, including Search or More.
Releasing outside the tabs, over a disabled tab, or canceling the gesture
leaves the selection alone. Keyboard navigation still works, and tapping
the minimized bar expands it.

Do not nest the bar under an ancestor that establishes a backdrop root
(`filter`, `opacity < 1`, `mask`, `contain: paint`) - it cancels the glass blur.

See the copied `types.ts` files for the complete public API and the SFC
headers for behavior and platform caveats.

## Source and development

The extension source is organized as follows:

- `src/templates/` contains the files copied into the host app.
- `src/install.ts` invokes `api.render("./templates")`.
- `src/uninstall.ts` removes the copied component folders and `spring.ts`.
- The repository's `playground/` is a local Quasar app for testing the extension.

Use the repository root for development commands:

```bash
pnpm install
pnpm run lint:check
pnpm run typecheck
pnpm run cycle
pnpm run dev
```

The template files are the source of truth. Do not edit generated copies under
`playground/src/components` directly. The npm package is named
`@develate/quasar-app-extension-quasar-ext-components`; Quasar installs it
using the shorter extension id `@develate/quasar-ext-components`. To publish,
update the package version and run `pnpm publish` from the `ae/` directory.

## License

MIT
