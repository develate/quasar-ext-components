# Quasar App Extension "@develate/quasar-ext-components"

A small library of Quasar components that are **copied into your app** on install
rather than imported from `node_modules`. You own the files afterwards: read them,
tweak them, delete what you do not need.

Currently ships:

- **PopGesture** - an iOS-style interactive back-swipe over a stack of panels.

## Install

```bash
quasar ext add @develate/quasar-ext-components
```

This renders into your app:

```
src/components/PopGesture/
├── PopGesture.vue          # the component
├── usePopGestureEngine.ts  # the pixel engine (no reactivity on the hot path)
├── types.ts                # public props / expose / engine types
└── index.ts                # barrel
```

If any of those files already exist you are asked per file whether to overwrite
or skip.

## Uninstall

```bash
quasar ext remove @develate/quasar-ext-components
```

This deletes `src/components/PopGesture` - including any edits you made there.

## PopGesture

```vue
<template>
  <q-page :style-fn="pageStyleFn" class="column no-wrap">
    <PopGesture ref="popRef" v-model="stack" class="col">
      <template #default="{ step, index }">
        <q-toolbar>
          <q-btn v-if="index > 0" icon="arrow_back" flat dense round @click="back" />
          <q-toolbar-title>{{ step.title }}</q-toolbar-title>
        </q-toolbar>
        <!-- panel content -->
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

// A generic SFC has no constructor type, so annotate with the exposed surface.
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

Vue owns the stack (which panels exist), the engine owns the pixels. A drag frame
is three inline style writes - no reactivity, no layout reads, no re-renders.

Notes:

- **Sizing.** The panels are absolutely stacked, so the *parent* must give the
  component a definite height (`class="col"` in a flex column, or `fullscreen`).
- **The swipe is an enhancement, never the only affordance.** Covered panels are
  `inert`; always render a visible back control too.
- The SFC header documents the remaining caveats (`history` vs. vue-router, and
  the iOS Safari edge-swipe conflict).

See `types.ts` for the full prop list; the notable ones are `edgeWidth`,
`fullWidth`, `mouse`, `history`, `fullscreen`, `scroller`, `parallax`,
`dimOpacity` and the per-frame `progressFn` callback.

## Donate

If you appreciate the work that went into this App Extension, please consider [donating to Quasar](https://donate.quasar.dev).
