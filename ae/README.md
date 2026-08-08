# @develate/quasar-ext-components

This package is a Quasar App Extension that copies app-owned Vue components into
the host project during installation. It currently provides:

- **BottomSheet** - named snap points, inline or modal presentation, spring
  releases, scroll handoff, focus management, and accessibility support.
- **PopGesture** - interactive back-swipe navigation over a stack of panels.
- **TabBar** - an iOS 26 "Liquid Glass" tab bar with FLIP morphs between item
  sets, a liquid selection pill, scroll-driven minimize, a search morph, an
  overflow tab, and a vertical rail on wide viewports.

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
  { name: "peek", height: 96 },
  { name: "half", height: "50%" },
  { name: "full", height: "92%" }
];
</script>
```

Inline mode requires a positioned parent with a definite height. Modal mode is
enabled with `modal`; it teleports to `teleportTo`, renders a scrim, handles
focus and Escape, and can lock document scrolling. Snap heights can be pixel
values, percentages, `px` strings, or `"content"`.

The full API is documented in the copied `BottomSheet.vue` SFC and
`types.ts`, including props, events, slots, accessibility options, and the
exposed `open()`, `close()`, `snapTo()`, and `remeasure()` methods.

## PopGesture

PopGesture uses a stack supplied through `v-model` and exposes `push()` and
`pop()` methods. Its parent must have a definite height, and the UI should
also provide a visible back control because the gesture is an enhancement.
Once the swipe owns the finger the dragged panel's scroller is frozen for the
rest of the gesture, and `blurOnDrag` (on by default) drops the caret so the
virtual keyboard gets out of the way.

## TabBar

```vue
<template>
  <div class="relative-position" style="height: 100dvh">
    <div id="feed" class="fit scroll"><!-- content --></div>

    <TabBar
      v-model="active"
      v-model:search="query"
      :items="items"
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
