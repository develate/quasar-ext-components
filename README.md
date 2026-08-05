# @develate/quasar-ext-components

A Quasar App Extension that copies source components into the host application when
the extension is installed. The copied files belong to the app, so they can be
read, customized, or removed without importing component code from the extension
at runtime.

## Included components

- **BottomSheet** - an interactive bottom sheet with named snap points, optional
  modal behavior, scrim and Escape handling, focus management, body-scroll
  locking, scroll handoff, and spring-based release animations.
- **PopGesture** - an iOS-style interactive back-swipe over a stack of panels,
  with optional history integration and scroll-memory support.

## Installation

Install the published extension from a Quasar app:

```bash
quasar ext add @develate/quasar-ext-components
```

The install script renders the extension template tree into the app. The
component files will be available at:

```
src/components/BottomSheet/
├── BottomSheet.vue
├── index.ts
├── spring.ts
├── types.ts
└── useBottomSheetEngine.ts

src/components/PopGesture/
├── PopGesture.vue
├── index.ts
├── types.ts
└── usePopGestureEngine.ts
```

If a target file already exists, Quasar asks whether it should be overwritten.
Uninstalling the extension removes both component folders, including local edits:

```bash
quasar ext remove @develate/quasar-ext-components
```

## BottomSheet

Import the copied component and its public types from the app alias:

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
        <div class="q-pa-md">
          <div class="text-h6">Bottom sheet</div>
          <p>Current step: {{ activeStep }}</p>
        </div>
      </template>

      <template #full>
        <div class="q-pa-md">
          Tallest-step content can use the named slot.
        </div>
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

For a modal sheet, add the `modal` prop. Modal mode teleports to
`teleportTo` (by default, `body`), renders a scrim, traps focus, supports
Escape-to-close, and can lock document scrolling.

Important BottomSheet notes:

- Inline mode needs a positioned parent with a definite height. Add Quasar's
  `relative-position` class and give the parent a height.
- `snapPoints` are ordered from shortest to tallest. Heights may be pixels,
  percentages, `px` strings, or `"content"`.
- The default slot is always rendered; a slot named after a snap point is
  rendered for that active step as well.
- Use `ref` with the exposed `open()`, `close()`, `snapTo()`, and
  `remeasure()` methods for programmatic control.
- The component keeps its layout alive while closed so scrolling and measured
  content can be restored. `lazy` only defers the first render.
- The SFC header and `types.ts` document the complete props, events, slots,
  exposed methods, and accessibility options.

## PopGesture

```vue
<template>
  <q-page :style-fn="pageStyleFn" class="column no-wrap">
    <PopGesture ref="popRef" v-model="stack" class="col">
      <template #default="{ step, index }">
        <q-toolbar>
          <q-btn
            v-if="index > 0"
            icon="arrow_back"
            flat
            dense
            round
            @click="back"
          />
          <q-toolbar-title>{{ step.title }}</q-toolbar-title>
        </q-toolbar>
      </template>
    </PopGesture>
  </q-page>
</template>

<script setup lang="ts">
import { ref, useTemplateRef } from "vue";

import { PopGesture } from "@/components/PopGesture";
import type { PopGestureExpose } from "@/components/PopGesture";

interface Step {
  id: string;
  title: string;
}

const stack = ref<Step[]>([{ id: "root", title: "Root" }]);
const popRef = useTemplateRef<PopGestureExpose<Step>>("popRef");

function push(step: Step): void {
  void popRef.value?.push(step);
}

function back(): void {
  void popRef.value?.pop();
}

function pageStyleFn(offset: number): Record<string, string> {
  return { height: `calc(100dvh - ${offset}px)` };
}
</script>
```

PopGesture notes:

- Its parent must provide a definite height; `class="col"` works in a Quasar
  flex column.
- A swipe is an enhancement, not the only back affordance. Render a visible
  back control as well.
- Covered panels are made inert and non-interactive.
- The SFC header documents the `history` and iOS Safari edge-swipe caveats.
- See `types.ts` for the full prop and exposed-method reference.

## Project layout

```
ae/                       Publishable Quasar App Extension package
ae/src/install.ts         Copies all files under ae/src/templates on install
ae/src/uninstall.ts       Removes the copied component folders on uninstall
ae/src/index.ts           Registers extension runtime configuration
ae/src/templates/         Source files copied into a host app
playground/               Local Quasar app used to develop and verify the extension
playground/src/components/ Generated app-owned copies; do not edit directly
```

The templates are the source of truth for the extension. The playground copies
are generated when the extension is invoked; edit the template, then run
`pnpm cycle` to refresh the playground.

## Development

Requirements:

- PNPM 11 or newer.
- Node.js 22.12+, 24+, or 26+.

Install dependencies from the extension project root:

```bash
pnpm install
```

Useful commands:

```bash
# Format and apply lint fixes
pnpm run lint

# Check formatting and lint without changing files
pnpm run lint:check

# Type-check the extension and playground
pnpm run typecheck

# Start the playground with hot reload
pnpm run dev

# Start the playground in SSR mode
pnpm run dev -m ssr

# Build the playground for production
pnpm --filter playground build

# Invoke the local extension into playground
pnpm run invoke

# Uninstall and reinstall it in playground, refreshing copied components
pnpm run cycle
```

Run `pnpm cycle` after changing install or uninstall scripts. For changes to
the copied components, update the template files and run `pnpm cycle`; do not
edit the generated playground copy directly.

## Publishing

The publishable package lives in `ae/`. Before publishing, update its version
and `ae/README.md`, then run:

```bash
cd ae
pnpm login
pnpm publish
```

The package name is
`@develate/quasar-app-extension-quasar-ext-components`; the extension is
installed in applications through the shorter public name
`@develate/quasar-ext-components`.

## License and support

This project is licensed under MIT. If you appreciate the work that went into
Quasar, consider [donating to Quasar](https://donate.quasar.dev).
