<template>
  <q-page :style-fn="pageStyleFn" class="column no-wrap">
    <div class="q-pa-sm q-gutter-x-md row items-center bg-grey-2">
      <q-toggle v-model="fullWidth" label="fullWidth" dense />
      <q-toggle v-model="mouse" label="mouse" dense />
      <q-space />
      <div class="text-caption text-grey-8">
        progress:
        <span ref="progressOut" class="text-weight-medium">0.00</span>
      </div>
    </div>

    <PopGesture
      ref="popRef"
      v-model="stack"
      class="col"
      :full-width="fullWidth"
      :mouse="mouse"
      :progress-fn="onProgress"
    >
      <template #default="{ step, index }">
        <q-toolbar class="bg-primary text-white">
          <q-btn
            v-if="index > 0"
            flat
            dense
            round
            icon="arrow_back"
            aria-label="Back"
            @click="back"
          />
          <q-toolbar-title>{{ step.title }}</q-toolbar-title>
        </q-toolbar>

        <q-list separator>
          <q-item
            v-for="row in rows"
            :key="row"
            clickable
            @click="pushChild(step, row)"
          >
            <q-item-section>
              <q-item-label>Item {{ row }}</q-item-label>
              <q-item-label caption>Tap to push a level deeper</q-item-label>
            </q-item-section>
            <q-item-section side>
              <q-icon name="chevron_right" />
            </q-item-section>
          </q-item>
        </q-list>
      </template>
    </PopGesture>
  </q-page>
</template>

<script setup lang="ts">
import { ref, useTemplateRef } from "vue";

import { PopGesture } from "@/components/PopGesture";
import type { PopGestureExpose } from "@/components/PopGesture";

interface DemoStep {
  id: string;
  title: string;
}

const rows = Array.from({ length: 30 }, (_, i) => i + 1);

const stack = ref<DemoStep[]>([{ id: "root", title: "Root" }]);
const fullWidth = ref(false);
const mouse = ref(true);

// A generic SFC has no constructor type, so InstanceType<typeof PopGesture> is
// not available - annotate the ref with the exposed surface instead.
const popRef = useTemplateRef<PopGestureExpose<DemoStep>>("popRef");
const progressOut = useTemplateRef<HTMLElement>("progressOut");

// QPage only sets min-height by default; PopGesture needs a definite one. The
// offset comes from the fixed header in the layout's `view` string.
function pageStyleFn(offset: number): Record<string, string> {
  return { height: `calc(100dvh - ${offset}px)` };
}

// Deliberately a plain DOM write and not a ref: this runs on every frame of a
// drag, and progressFn must not touch reactivity.
function onProgress(progress: number): void {
  const el = progressOut.value;
  if (el !== null) el.textContent = progress.toFixed(2);
}

function pushChild(parent: DemoStep, row: number): void {
  const title = `${parent.title} / ${row}`;
  // Deriving the id from the path (instead of a random value) is what lets the
  // scroll memory survive a pop -> re-push of the same step.
  void popRef.value?.push({ id: title, title });
}

function back(): void {
  void popRef.value?.pop();
}
</script>
