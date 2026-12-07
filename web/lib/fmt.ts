// Base-unit (6-decimal) helpers for the app. Amounts stay bigint until display.
export const DEC = 1_000_000n;

export const toNum = (v: bigint, d = 6) => Number(v) / 10 ** d;

export function usdc(v: bigint | number, digits = 2) {
  const n = typeof v === "bigint" ? toNum(v) : v;
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function signedUsdc(v: bigint | number) {
  const n = typeof v === "bigint" ? toNum(v) : v;
  return (n >= 0 ? "+" : "−") + usdc(Math.abs(n));
}

/** Parse a user-typed decimal string into base units (never floats). Returns null if invalid. */
export function parseAmount(s: string, decimals = 6): bigint | null {
  const t = s.trim().replace(/,/g, "");
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [w, f = ""] = t.split(".");
  if (f.length > decimals) return null;
  return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
}

export const fromUnits = (v: bigint, decimals = 6) => {
  const s = v.toString().padStart(decimals + 1, "0");
  const w = s.slice(0, -decimals), f = s.slice(-decimals).replace(/0+$/, "");
  return f ? `${w}.${f}` : w;
};

export const price = (e6: bigint) => usdc(e6, toNum(e6) >= 1000 ? 2 : toNum(e6) >= 1 ? 2 : 4);
export const pctPpm = (ppm: number, d = 2) => (ppm / 10_000).toFixed(d) + "%";
export const short = (k: { toBase58(): string } | string) => {
  const s = typeof k === "string" ? k : k.toBase58();
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
};

/** Model months → wall-clock text under the devnet time scale (1 = real time). */
export function realTime(months: number, timeScale: number) {
  const secs = (months * 30.4375 * 86400) / Math.max(1, timeScale);
  if (secs < 90) return `${Math.round(secs)} s`;
  if (secs < 5400) return `${Math.round(secs / 60)} min`;
  if (secs < 172800) return `${(secs / 3600).toFixed(1)} h`;
  return `${(secs / 86400).toFixed(0)} days`;
}
