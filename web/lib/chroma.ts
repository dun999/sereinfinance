// The one accent of the design system: a chromatic ramp laid over neutral greys.
export const CHROMA = ["#3A6BFF", "#8A5CF6", "#EC4899", "#FF7A3D"] as const;

const RGB = CHROMA.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));

/** Colour at position u ∈ [0,1] along the chromatic ramp. */
export function chroma(u: number, a = 1) {
  const x = Math.min(0.9999, Math.max(0, u)) * (RGB.length - 1);
  const i = Math.floor(x), f = x - i;
  const c = RGB[i].map((v, k) => Math.round(v + (RGB[i + 1][k] - v) * f));
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}
