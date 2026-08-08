/**
 * Critically-damped-ish spring, sampled into a CSS `linear()` easing string.
 *
 * The point is to keep a spring on the compositor. A JS-driven spring (rAF -> style.transform) is
 * a main-thread animation: it stutters behind any Vue render and dies while the tab is throttled.
 * WAAPI runs transform/opacity on the compositor but accepts only a timing function, not a physics
 * model, so we integrate the spring once at release and hand the browser the answer.
 *
 * Units: stiffness/damping/mass are familiar per-SECOND values while component time is in
 * MILLISECONDS. omega0 is divided by 1000 exactly once here. Forgetting that makes the spring
 * 1000x too stiff and produces `linear(0, 1, 1, ...)`.
 */

const SAMPLE_HZ = 120;
const MIN_SAMPLES = 4;
const MAX_SAMPLES = 128;
const REST_RATIO = 0.0015;
const MIN_DURATION = 60;

export interface SpringSpec {
  stiffness: number;
  damping: number;
  mass: number;
  maxDuration: number;
}

export interface SpringEasing {
  /** `linear(...)`, or a velocity-derived bezier on older browsers. */
  easing: string;
  duration: number;
  /** Uniform time-slice progress, pinned to exactly 0 and 1 at the ends. */
  samples: readonly number[];
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.round(clamp(value, min, max));
}

/**
 * @param spec spring parameters in per-second units
 * @param v0n normalised release velocity in 1/ms; negative means moving toward the target
 */
export function springEasing(spec: SpringSpec, v0n: number): SpringEasing {
  const mass = spec.mass > 0 ? spec.mass : 1;
  const stiffness = spec.stiffness > 0 ? spec.stiffness : 1;
  const maximum = Math.max(MIN_DURATION, spec.maxDuration);
  const w0 = Math.sqrt(stiffness / mass) / 1000;
  const zeta = Math.max(0, spec.damping) / (2 * Math.sqrt(stiffness * mass));

  let u: (t: number) => number;
  if (zeta < 1 - 1e-4) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    const b = (v0n + zeta * w0) / wd;
    u = (t) => Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + b * Math.sin(wd * t));
  } else if (zeta <= 1 + 1e-4) {
    const b = v0n + w0;
    u = (t) => (1 + b * t) * Math.exp(-w0 * t);
  } else {
    const r = w0 * Math.sqrt(zeta * zeta - 1);
    const r1 = -zeta * w0 + r;
    const r2 = -zeta * w0 - r;
    const c2 = (v0n - r1) / (r2 - r1);
    const c1 = 1 - c2;
    u = (t) => c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t);
  }

  let duration = MIN_DURATION;
  for (let t = 0; t <= maximum; t += 1) {
    if (Math.abs(u(t)) > REST_RATIO) duration = t + 1;
  }
  duration = clamp(duration, MIN_DURATION, maximum);

  const count = clampInt(Math.round((duration / 1000) * SAMPLE_HZ) + 1, MIN_SAMPLES, MAX_SAMPLES);
  const samples: number[] = new Array<number>(count);
  for (let i = 0; i < count; i += 1) {
    samples[i] = 1 - u((i / (count - 1)) * duration);
  }
  // Float residue survives `fill: forwards`; pinning prevents a permanent sub-pixel offset.
  samples[0] = 0;
  samples[count - 1] = 1;

  const easing = supportsLinearEasing()
    ? `linear(${samples.map(format).join(',')})`
    : bezierFallback(v0n, duration);
  return { easing, duration, samples };
}

/** Exposed for the demo and consumers that want to report capability without parsing an easing. */
export function supportsLinearSpringEasing(): boolean {
  return supportsLinearEasing();
}

function format(value: number): string {
  return value.toFixed(4).replace(/\.?0+$/, '');
}

let linearSupport: boolean | null = null;

/** Lazy rather than module-scope DOM access so Quasar SSR builds can import the module. */
function supportsLinearEasing(): boolean {
  if (linearSupport !== null) return linearSupport;
  linearSupport =
    typeof CSS !== 'undefined' &&
    typeof CSS.supports === 'function' &&
    CSS.supports('transition-timing-function', 'linear(0, 0.5, 1)');
  return linearSupport;
}

/** Older browsers cannot overshoot, but this preserves the release's initial speed. */
function bezierFallback(v0n: number, duration: number): string {
  const slope = clamp(-v0n * duration, 0, 8);
  const p1x = 0.2;
  const p1y = clamp(slope * p1x, 0, 2);
  return `cubic-bezier(${p1x}, ${Number(p1y.toFixed(3))}, 0.2, 1)`;
}
