# @develate/quasar-ext-components

This package is a Quasar App Extension that copies app-owned Vue components into
the host project during installation. It currently provides:

- **BottomSheet** - named snap points, inline or modal presentation, spring
  releases, scroll handoff, focus management, and accessibility support.
- **PopGesture** - interactive back-swipe navigation over a stack of panels.

## Install

```bash
quasar ext add @develate/quasar-ext-components
```

The extension copies these folders into the host app:

```
src/components/BottomSheet/
src/components/PopGesture/
```

Import components from the copied app files:

```ts
import { BottomSheet } from "@/components/BottomSheet";
import { PopGesture } from "@/components/PopGesture";
```

Uninstalling removes both folders and any edits made to those copied files:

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

See the copied `types.ts` files for the complete public API and the SFC
headers for behavior and platform caveats.

## Source and development

The extension source is organized as follows:

- `src/templates/` contains the files copied into the host app.
- `src/install.ts` invokes `api.render("./templates")`.
- `src/uninstall.ts` removes the copied component folders.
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
