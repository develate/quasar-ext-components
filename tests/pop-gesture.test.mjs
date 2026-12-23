import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const engineUrl = process.env.POP_GESTURE_ENGINE
  ? pathToFileURL(process.env.POP_GESTURE_ENGINE)
  : new URL(
      "../ae/src/templates/src/components/PopGesture/usePopGestureEngine.ts",
      import.meta.url
    );
const { usePopGestureEngine } = await import(engineUrl);

class Panel extends EventTarget {
  style = {};
  isConnected = true;
  clientWidth = 400;
  scrollTop = 60;
  parts = new Map();
  captures = new Set();

  querySelector(selector) {
    return this.parts.get(selector) ?? null;
  }

  getBoundingClientRect() {
    return { left: 0, right: 400, width: 400 };
  }

  setAttribute() {}
  removeAttribute() {}

  setPointerCapture(id) {
    this.captures.add(id);
  }

  hasPointerCapture(id) {
    return this.captures.has(id);
  }

  releasePointerCapture(id) {
    this.captures.delete(id);
  }

  animate() {
    return { finished: Promise.resolve(), cancel() {} };
  }
}

function pointer(target, type, x, t, y = 0) {
  const event = new Event(type);
  Object.defineProperties(event, {
    pointerId: { value: 1 },
    isPrimary: { value: true },
    pointerType: { value: "touch" },
    clientX: { value: x },
    clientY: { value: y },
    timeStamp: { value: t }
  });
  target.dispatchEvent(event);
}

function fixture(t, { rtl = false } = {}) {
  const window = new EventTarget();
  window.matchMedia = () =>
    Object.assign(new EventTarget(), { matches: false });
  const globals = {
    window,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    }
  };
  const restoreGlobals = [];
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    restoreGlobals.push(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }

  const root = new Panel();
  const under = new Panel();
  const top = new Panel();
  const scroller = new Panel();
  top.parts.set(":scope > [data-pg-scroll]", scroller);
  under.parts.set(":scope > [data-pg-dim]", new Panel());
  const keys = [0, 1];
  const ended = [];
  let started = 0;
  const engine = usePopGestureEngine({
    getKeys: () => keys,
    getPanel: key => (key === 0 ? under : top),
    getConfig: () => ({
      edgeWidth: 24,
      fullWidth: true,
      mouse: false,
      blurOnDrag: false,
      parallax: 0.3,
      dimOpacity: 0.16,
      duration: 420,
      easing: "linear",
      commitThreshold: 0.5,
      velocityThreshold: 0.35,
      lockThreshold: 8,
      disabled: false,
      progressFn: undefined
    }),
    isRtl: () => rtl,
    onDraggingChange() {},
    onGestureStart: () => started++,
    onGestureEnd: committed => ended.push(committed),
    onCommitPop: () => keys.pop()
  });
  engine.mount(root);
  engine.park();
  t.after(() => {
    engine.destroy();
    for (const restore of restoreGlobals) restore();
  });
  return { root, window, keys, ended, scroller, started: () => started };
}

test("a fast forward swipe below the distance threshold commits", async t => {
  const f = fixture(t);
  pointer(f.root, "pointerdown", 10, 0);
  pointer(f.window, "pointermove", 60, 2);
  pointer(f.window, "pointerup", 90, 5);
  await setImmediate();
  assert.equal(f.keys.length, 1, "fast swipe must pop the top panel");
  assert.deepEqual(f.ended, [true]);
});

test("a fast swipe delivered only at release commits", async t => {
  const f = fixture(t);
  pointer(f.root, "pointerdown", 10, 0);
  pointer(f.window, "pointerup", 90, 5);
  await setImmediate();
  assert.equal(f.keys.length, 1, "release-only fast swipe must pop");
  assert.equal(f.started(), 1);
  assert.deepEqual(f.ended, [true]);
});

test("release movement past the distance threshold commits", async t => {
  const f = fixture(t);
  pointer(f.root, "pointerdown", 10, 0);
  pointer(f.window, "pointermove", 40, 20);
  pointer(f.window, "pointerup", 230, 200);
  await setImmediate();
  assert.equal(f.keys.length, 1, "final pointer position must decide the pop");
  assert.deepEqual(f.ended, [true]);
});

for (const rtl of [false, true]) {
  const direction = rtl ? "RTL" : "LTR";
  // Mirror the same physical gesture around the panel's leading edge.
  const x = value => (rtl ? 400 - value : value);

  test(`${direction}: high-frequency samples preserve fling velocity`, async t => {
    const f = fixture(t, { rtl });
    pointer(f.root, "pointerdown", x(10), 0);
    for (let i = 0; i < 6; i++) {
      pointer(f.window, "pointermove", x(20 + i * 10), 40 + i);
    }
    pointer(f.window, "pointerup", x(90), 46);
    await setImmediate();
    assert.equal(f.keys.length, 1);
    assert.deepEqual(f.ended, [true]);
    assert.equal(f.scroller.style.overflowY, "");
    assert.equal(f.scroller.scrollTop, 60);
  });

  test(`${direction}: a fast reverse fling cancels past halfway`, async t => {
    const f = fixture(t, { rtl });
    pointer(f.root, "pointerdown", x(10), 0);
    pointer(f.window, "pointermove", x(310), 120);
    pointer(f.window, "pointermove", x(290), 122);
    pointer(f.window, "pointerup", x(270), 125);
    await setImmediate();
    assert.equal(f.keys.length, 2);
    assert.deepEqual(f.ended, [false]);
  });

  test(`${direction}: a paused short swipe cancels`, async t => {
    const f = fixture(t, { rtl });
    pointer(f.root, "pointerdown", x(10), 0);
    pointer(f.window, "pointermove", x(60), 30);
    pointer(f.window, "pointerup", x(60), 200);
    await setImmediate();
    assert.equal(f.keys.length, 2);
    assert.deepEqual(f.ended, [false]);
    assert.equal(f.scroller.style.overflowY, "");
  });

  test(`${direction}: a paused long swipe commits`, async t => {
    const f = fixture(t, { rtl });
    pointer(f.root, "pointerdown", x(10), 0);
    pointer(f.window, "pointermove", x(250), 30);
    pointer(f.window, "pointerup", x(250), 200);
    await setImmediate();
    assert.equal(f.keys.length, 1);
    assert.deepEqual(f.ended, [true]);
  });
}

test("a tap with small timestamp spans does not start a pop", async t => {
  const f = fixture(t);
  pointer(f.root, "pointerdown", 10, 0);
  pointer(f.window, "pointerup", 12, 0);
  await setImmediate();
  assert.equal(f.keys.length, 2);
  assert.equal(f.started(), 0);
  assert.deepEqual(f.ended, []);
});

test("vertical release movement remains a scroll", async t => {
  const f = fixture(t);
  pointer(f.root, "pointerdown", 10, 0);
  pointer(f.window, "pointerup", 30, 5, 80);
  await setImmediate();
  assert.equal(f.keys.length, 2);
  assert.equal(f.started(), 0);
  assert.deepEqual(f.ended, []);
});

test("pointer cancellation still cancels a fast swipe", async t => {
  const f = fixture(t);
  pointer(f.root, "pointerdown", 10, 0);
  pointer(f.window, "pointermove", 250, 2);
  pointer(f.window, "pointercancel", 300, 5);
  await setImmediate();
  assert.equal(f.keys.length, 2);
  assert.deepEqual(f.ended, [false]);
  assert.equal(f.scroller.style.overflowY, "");
});
