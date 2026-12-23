# @develate/quasar-ext-components

A Quasar App Extension that copies source components into the host application when
the extension is installed. The copied files belong to the app, so they can be
read, customized, or removed without importing component code from the extension
at runtime.

## Included components

- **BottomSheet** - an interactive bottom sheet with named snap points,
  per-step margins and corner radii that morph while dragging, optional modal
  behavior, scrim and Escape handling, focus management, body-scroll locking,
  scroll handoff, and spring-based release animations.
- **PopGesture** - an iOS-style interactive back-swipe over a stack of panels,
  with optional history integration and scroll-memory support.
- **TabBar** - an iOS 26 "Liquid Glass" tab bar: FLIP morphs between item sets,
  a liquid selection pill, optional drag selection, scroll-driven minimize, a
  built-in search morph, an overflow tab, and an automatic vertical rail on
  wide viewports.

## Installation

Install the published extension from a Quasar app:

```bash
quasar ext add @develate/quasar-ext-components
```

The install script renders the extension template tree into the app. The
component files will be available at:

```
src/components/spring.ts          Shared sampled spring easing (BottomSheet + TabBar)

src/components/BottomSheet/
├── BottomSheet.vue
├── index.ts
├── types.ts
└── useBottomSheetEngine.ts

src/components/PopGesture/
├── PopGesture.vue
├── index.ts
├── types.ts
└── usePopGestureEngine.ts

src/components/TabBar/
├── TabBar.vue
├── index.ts
├── types.ts
└── useTabBarEngine.ts
```

`spring.ts` sits beside the component folders rather than inside one of them,
because BottomSheet and TabBar both import it as `../spring`. Keep it where the
install script put it, or fix the two import paths.

If a target file already exists, Quasar asks whether it should be overwritten.
Uninstalling the extension removes the three component folders and `spring.ts`,
including local edits:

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
  // A floating step: it detaches from the container edges and rounds all four
  // corners. The insets and the radius are interpolated while the sheet moves,
  // so a step change morphs the shape instead of jumping it.
  { name: "peek", height: 96, margin: { x: 28, bottom: 24 }, radius: 28 },
  { name: "half", height: "50%", margin: { x: 8, bottom: 10 }, radius: 20 },
  // No margin: flush with the container edge, square bottom corners.
  { name: "full", height: "92%", radius: 16 }
];
</script>
```

For a modal sheet, add the `modal` prop. Modal mode teleports to
`teleportTo` (by default, `body`), renders a scrim, traps focus, supports
Escape-to-close, and can lock document scrolling.

### Margins and radii

Each snap point may float away from the container with an optional `margin`
and `radius`:

```ts
{
  name: "card",
  height: "50%",
  margin: { x: 16, bottom: 16, top: "10%" },
  radius: 28
}
```

- `margin` accepts `x` (shorthand for `left` and `right`), `left`, `right`,
  `bottom`, and `top`. Omitted edges are `0`.
- A `BottomSheetLength` is a plain number (always pixels), a `"NNpx"` string,
  or a `"NN%"` string - a percentage of the container width for horizontal
  lengths and of its height for vertical ones. Note that this differs from
  `height`, where a bare number between 0 and 1 is a fraction.
- `margin.top` is headroom only: it caps how tall the step may resolve, acting
  as a per-step `maxHeightFraction`. The sheet is never pushed away from the
  top gap.
- `radius` defaults to the CSS `--bs-radius`. The bottom corners round only
  while `margin.bottom` is non-zero, so a flush step keeps square corners
  against the container edge.
- The gap cannot come from the sheet itself - a box translated downward can
  never show its own bottom edge - so it is produced by an inset clipping box
  (`[data-bs-frame]`) between the root and the sheet. Because it clips, the
  sheet's shadow does not cross into the margin: a floating step reads as
  elevated through the scrim and its own surface.
- Horizontal insets are real layout, so content reflows with the sheet exactly
  as it does natively. All of these writes are skipped entirely when no step
  declares a `margin` or a `radius`, which keeps the plain full-width sheet on
  the same fast path as before.
- Combining a `"content"` height with horizontal margins logs a warning:
  content is measured at the width the sheet currently has, so a step whose
  margins differ from the measured one can resolve to a height its own content
  does not need.

Important BottomSheet notes:

- Inline mode needs a positioned parent with a definite height. Add Quasar's
  `relative-position` class and give the parent a height.
- `snapPoints` may be listed in any order. Heights may be pixels, fractions
  between 0 and 1, percentages, `px` strings, or `"content"`.
- Resolved steps are sorted by POSITION, bottom-most first - not by height.
  With margins a short floating step can sit above a taller flush one, so
  `stepBy()`, the reported step index and `getSnapHeights()` all follow the
  on-screen order. `stepBy()` with a positive delta always moves the sheet up.
- The default slot is always rendered; a slot named after a snap point is
  rendered for that active step as well.
- Use `ref` with the exposed `open()`, `close()`, `snapTo()`, and
  `remeasure()` methods for programmatic control.
- The component keeps its layout alive while closed so scrolling and measured
  content can be restored. `lazy` only defers the first render.
- `blurOnDrag` (on by default) blurs text entry when a drag takes over, which
  dismisses the virtual keyboard. Only text-ish inputs, textareas and
  contenteditable hosts are blurred; buttons and the drag handle keep focus.
- Colors, the base radius and the shadow come from CSS custom properties on
  the sheet: `--bs-sheet-bg`, `--bs-radius`, `--bs-shadow`, `--bs-scrim-color`,
  `--bs-handle-color`, and `--bs-content-pad`. A per-step `radius` overrides
  `--bs-radius` for that step.
- The SFC header and `types.ts` document the complete props, events, slots,
  exposed methods, and accessibility options. `types.ts` exports
  `BottomSheetHeight`, `BottomSheetLength`, `BottomSheetMargin`,
  `BottomSheetSnapPoint`, `BottomSheetSnap`, `BottomSheetFrame`,
  `BottomSheetPart`, `BottomSheetProps`, `BottomSheetEmits` and
  `BottomSheetExpose`.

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
- The root clips outgoing panels with `overflow: clip`. This keeps the panel
  stack in place when iOS scrolls a focused input into view.
- The swipe uses the final pointer position and velocity, even when the browser
  delivers the first movement at release. A forward fling at `velocityThreshold`
  (default `0.35` px/ms) pops the panel, and a reverse fling at that speed
  cancels. Slower releases pop once progress exceeds `commitThreshold`
  (default `0.5`, halfway across the panel). Both directions mirror in RTL.
- Once the axis locks to x, the dragged panel's scroller is frozen for the rest
  of the gesture, so a vertical drift cannot fight the pop.
- `blurOnDrag` (on by default) blurs text entry when the swipe takes over, which
  dismisses the virtual keyboard. Buttons and links keep their focus.
- The SFC header documents the `history` and iOS Safari edge-swipe caveats.
- See `types.ts` for the full prop and exposed-method reference.

## TabBar

```vue
<template>
  <div class="relative-position" style="height: 100dvh">
    <div id="feed" class="fit scroll">
      <!-- page content -->
    </div>

    <TabBar
      ref="barRef"
      v-model="active"
      v-model:search="query"
      :items="items"
      scrubbable
      :minimize="true"
      scroll-target="#feed"
      aria-label="Main tabs"
      @select="onSelect"
      @search-submit="onSearchSubmit"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, useTemplateRef } from "vue";

import { TabBar } from "@/components/TabBar";
import type { TabBarItem } from "@/components/TabBar";

const active = ref("home");
const query = ref("");
const barRef = useTemplateRef<InstanceType<typeof TabBar>>("barRef");

const items: TabBarItem[] = [
  { name: "home", label: "Home", icon: "home", badge: 3 },
  { name: "browse", label: "Browse", icon: "explore" },
  { name: "search", label: "Search", icon: "search", role: "search" },
  { name: "profile", label: "Profile", icon: "person" }
];

function onSelect(name: string): void {
  console.log("selected", name);
}

function onSearchSubmit(value: string): void {
  console.log("search", value);
}
</script>
```

TabBar notes:

- The bar is `position: absolute` by default, so it needs a positioned parent
  with a definite height. Use the `fixed` prop to pin it to the viewport
  instead.
- `items` is watched by REFERENCE. Mutating the array in place will not morph -
  pass a new array. Tabs whose `name` survives a swap travel to their new slot;
  the rest fade in or out.
- `scrubbable` is off by default. Enable it to press an enabled tab and drag
  across the expanded bar or rail. Each enabled tab highlights under the
  pointer. Releasing focuses and activates that tab, including Search or More.
  Releasing outside the tabs, over a disabled tab, or canceling the gesture
  leaves the selection alone. Keyboard navigation still works, and tapping
  the minimized bar expands it.
- An item with `role: 'search'` turns that tab into the trigger that morphs the
  whole bar into a search field. `openSearch()` and `closeSearch()` do the same
  programmatically; call `openSearch()` synchronously from a user gesture so the
  focus lands and the keyboard opens.
- `minimize` collapses the bar to a compact capsule while `scrollTarget` is
  scrolled away from the top. `scrollTarget` takes a selector, an element, or
  `window`.
- `maxVisible` collapses the tail of the list into a synthesized overflow tab
  that emits `more` with the items it stands for. A selected tab that falls into
  the overflow is kept visible.
- `orientation: 'auto'` switches to a vertical rail once the available width
  reaches `sidebarAt`.
- The three presets (`glass`, `solid`, `plain`) only set `--tb-*` custom
  properties, so any of them can be overridden from the consuming stylesheet.
- Do not place the bar inside an ancestor that establishes a backdrop root
  (`filter`, `opacity < 1`, `mask`, `contain: paint`, or a `will-change` naming
  one of them) - it silently cancels `backdrop-filter` and the glass disappears.
- `glassDuringMotion: 'freeze'` swaps the live blur for a static fill while the
  capsule resizes. It is the cheapest way out if a minimize janks on a low-end
  device.
- The component runs no JavaScript per animation frame: transitions are handed
  to WAAPI as sampled spring timing from `spring.ts`. State changes are reported
  through the `stateFn` callback prop, never per frame.
- `types.ts` documents the full props, events, slots (`item`, `icon`, `label`,
  `badge`, `search`, `background`) and the exposed `select()`, `expand()`,
  `minimize()`, `openSearch()`, `closeSearch()` and `remeasure()` methods.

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

The generated playground copies are excluded from `oxfmt` and `oxlint` in
`oxfmt.config.ts` / `oxlint.config.ts` so they stay byte-identical to the
templates. Adding a new component to `ae/src/templates` means adding its
playground path to both ignore lists.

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

The npm package is published as
`@develate/quasar-app-extension-quasar-ext-components`. Quasar installs it
through the shorter extension id `@develate/quasar-ext-components`.

## License and support

This project is licensed under MIT. If you appreciate the work that went into
Quasar, consider [donating to Quasar](https://donate.quasar.dev).
