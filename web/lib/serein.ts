// Every number on the page comes from data/snapshot.json, produced by model/serein_model.py
// (Kamino public API + DefiLlama). Formulas here mirror the Python model.
import snap from "@/data/snapshot.json";

export const D = snap;
export const P0 = snap.params.principal;
export const K = snap.kamino_usdc_realized;
export const SC = snap.scenarios;
export const Q = snap.quotes;
export const EX = snap.example;
export const PROJ = snap.projection;
export const JEN = snap.jensen_regime;
export const DAILY = snap.daily_apy as unknown as [string, number][];

export const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** APY is quoted with compounding; swept yield never compounds, so the repayment rate is ln(1+APY). */
export const cashRate = (apy: number) => Math.log1p(apy);
/** Months for flat debt D to be repaid by principal P earning `apy` (decimal). */
export const months = (debt: number, P: number, apy: number) => {
  const r = cashRate(apy);
  return r > 0 ? (debt / (P * r)) * 12 : Infinity;
};

export const usd = (x: number, d = 2) =>
  "$" + x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
export const pct = (x: number, d = 2) => x.toFixed(d) + "%";

const GEN = new Date(snap.generated_at);
const start = Date.UTC(GEN.getUTCFullYear(), GEN.getUTCMonth(), GEN.getUTCDate());
export const genDate = `${GEN.getUTCDate()} ${MON[GEN.getUTCMonth()]} ${GEN.getUTCFullYear()}`;
export const addMonths = (m: number) => {
  const d = new Date(start + Math.round(m * 30.4375) * 864e5);
  return `${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
export const fmtDay = (s: string) => {
  const d = new Date(s + "T00:00:00Z");
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};
export const fmtMon = (s: string) => {
  const d = new Date(s.length === 7 ? s + "-01T00:00:00Z" : s + "T00:00:00Z");
  return `${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

type Venue = { protocol: string; asset: string; market: string; apy: number };
const venues = snap.venues as Venue[];
export const kamino = venues.find((v) => v.protocol === "Kamino" && v.market === "Main market")!;
export const jupiter = venues.find((v) => v.protocol === "Jupiter Lend" && v.asset === "USDC")!;
const SLUG: Record<string, string> = { Kamino: "kamino", "Jupiter Lend": "jupiter-lend", Save: "save" };
export const marquee: { name: string; slug: string; asset: string; apy: number }[] = venues
  .filter((v) => ["USDC", "USDT", "PYUSD"].includes(v.asset) && SLUG[v.protocol])
  .map((v) => ({
    name: v.protocol === "Kamino" && v.market !== "Main market" ? `Kamino ${v.market.replace(/ vault$/, "")}` : v.protocol,
    slug: SLUG[v.protocol],
    asset: v.asset,
    apy: v.apy,
  }));

/** Longest payback window a margin draw can use. Mirrors MAX_HORIZON_MONTHS in the program. */
const MAX_WINDOW = 36;
const PR = snap.params;
/** Margin budget over `m` months: 80% of the low-case yield, discounted monthly at the LP hurdle. */
const budgetAt = (P: number, m: number) => {
  const i = PR.lp_hurdle / 12;
  let a = 0, d = 1;
  for (let k = 0; k < m; k++) { d /= 1 + i; a += d; }
  return ((P * cashRate(PR.underwriting_rate / 100) * a) / 12) * PR.haircut;
};
/** Most margin `P` of collateral can draw, net of the flat fee. */
export const maxMargin = (P: number) => budgetAt(P, MAX_WINDOW) / (1 + PR.premium);
export const feeRate = PR.premium;

export const baseApy = SC.base.rate / 100;
export const monthlyYield = (P0 * cashRate(baseApy)) / 12;
export const dailyYield = (P0 * cashRate(baseApy)) / 365;
