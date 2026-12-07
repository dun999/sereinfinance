"use client";

import { motion } from "motion/react";
import { EASE, Reveal, Words } from "./motion";
import { EX, P0, SC, usd } from "@/lib/serein";

const W = 300, H = 150, M = { l: 30, r: 10, t: 12, b: 22 };
const draw = (delay = 0) => ({
  initial: { pathLength: 0 },
  whileInView: { pathLength: 1 },
  viewport: { once: true, margin: "-10%" },
  transition: { duration: 1.6, ease: EASE, delay },
});
const fadeIn = (delay = 0) => ({ initial: { opacity: 0 }, whileInView: { opacity: 1 }, viewport: { once: true }, transition: { duration: 0.5, delay } });
const path = (xs: number[], f: (x: number) => number, sx: (x: number) => number, sy: (y: number) => number) =>
  xs.map((x, i) => `${i ? "L" : "M"}${sx(x).toFixed(1)} ${sy(f(x)).toFixed(1)}`).join("");
const range = (a: number, b: number, n: number) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);

/** Growth of $1 a year: APY compounds, swept yield does not. */
function PlotCash() {
  const apy = SC.base.rate / 100, r = Math.log1p(apy), Y = 10;
  const sx = (t: number) => M.l + (t / Y) * (W - M.l - M.r);
  const top = Math.pow(1 + apy, Y) - 1;
  const sy = (v: number) => H - M.b - (v / top) * (H - M.t - M.b);
  const xs = range(0, Y, 40);
  return (
    <svg className="mplot" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <line x1={M.l} x2={W - M.r} y1={H - M.b} y2={H - M.b} style={{ stroke: "var(--line-2)" }} />
      <text x={M.l} y={H - 6}>0</text><text x={W - M.r} y={H - 6} textAnchor="end">10 yrs</text>
      <motion.path d={path(xs, (t) => Math.pow(1 + apy, t) - 1, sx, sy)} fill="none" stroke="#A8A9AF" strokeWidth={2} strokeDasharray="4 3" {...draw(0.1)} />
      <motion.path d={path(xs, (t) => r * t, sx, sy)} fill="none" stroke="#8A5CF6" strokeWidth={2} {...draw(0.3)} />
      <motion.g {...fadeIn(1.4)}>
        <text x={sx(Y) - 4} y={sy(top) - 4} textAnchor="end" className="lbl">APY, if it compounded</text>
        <text x={sx(Y) - 4} y={sy(r * Y) + 14} textAnchor="end" className="lbl">what is paid out</text>
      </motion.g>
    </svg>
  );
}

/** Months to release vs yield: a hyperbola, steep on the left. */
function PlotTime() {
  const D0 = EX.obligation, f = (a: number) => (D0 / (P0 * Math.log1p(a / 100))) * 12;
  const sx = (a: number) => M.l + ((a - 1) / 7) * (W - M.l - M.r);
  const sy = (m: number) => H - M.b - (Math.min(m, 40) / 40) * (H - M.t - M.b);
  const pts = (["stress", "floor", "base", "upside"] as const).map((k) => SC[k]);
  return (
    <svg className="mplot" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <line x1={M.l} x2={W - M.r} y1={H - M.b} y2={H - M.b} style={{ stroke: "var(--line-2)" }} />
      <text x={M.l} y={H - 6}>1%</text><text x={W - M.r} y={H - 6} textAnchor="end">8% APY</text>
      <text x={M.l - 6} y={sy(36) + 3} textAnchor="end">36</text><text x={M.l - 6} y={sy(12) + 3} textAnchor="end">12</text>
      <motion.path d={path(range(1.25, 8, 60), f, sx, sy)} fill="none" stroke="#8A5CF6" strokeWidth={2} {...draw(0.1)} />
      {pts.map((s, i) => (
        <motion.g key={s.label} {...fadeIn(1 + i * 0.12)}>
          <circle cx={sx(s.rate)} cy={sy(s.months_to_release)} r={4} strokeWidth={2} style={{ fill: i === 0 ? "#F2542D" : "var(--ink)", stroke: "var(--bg)" }} />
          <text x={sx(s.rate) + 8} y={sy(s.months_to_release) - 6} className="lbl">{s.months_to_release.toFixed(1)} mo</text>
        </motion.g>
      ))}
    </svg>
  );
}

/** Debt over time at the worst month's yield: flat premium clears, compounding debt can spiral. */
function PlotSpiral() {
  const S = SC.stress, r = S.cash_rate / 100, b = Math.log1p(EX.borrow_apy_reference / 100), Pr = P0 * r;
  const flat = (D0: number) => (t: number) => Math.max(0, D0 - (Pr * t) / 12) / D0;
  const comp = (D0: number) => (t: number) => Math.max(0, (D0 - Pr / b) * Math.exp((b * t) / 12) + Pr / b) / D0;
  const big = Math.round(S.spiral_threshold_credit * 1.5);
  const sx = (t: number) => M.l + (t / 48) * (W - M.l - M.r);
  const sy = (v: number) => H - M.b - (Math.min(v, 1.5) / 1.5) * (H - M.t - M.b);
  const xs = range(0, 48, 48);
  return (
    <svg className="mplot" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <line x1={M.l} x2={W - M.r} y1={H - M.b} y2={H - M.b} style={{ stroke: "var(--line-2)" }} />
      <line x1={M.l} x2={W - M.r} y1={sy(1)} y2={sy(1)} strokeDasharray="3 3" style={{ stroke: "var(--line)" }} />
      <text x={M.l - 6} y={sy(1) + 3} textAnchor="end">100%</text>
      <text x={M.l} y={H - 6}>0</text><text x={W - M.r} y={H - 6} textAnchor="end">48 mo</text>
      <motion.path d={path(xs, comp(big), sx, sy)} fill="none" stroke="#F2542D" strokeWidth={2} {...draw(0.1)} />
      <motion.path d={path(xs, flat(EX.obligation), sx, sy)} fill="none" stroke="#8A5CF6" strokeWidth={2} {...draw(0.3)} />
      <motion.g {...fadeIn(1.4)}>
        <text x={sx(46)} y={sy(comp(big)(46)) + 14} textAnchor="end" className="lbl">with interest, {usd(big, 0)}</text>
        <text x={sx(31)} y={sy(0) - 8} className="lbl">flat 5% fee</text>
      </motion.g>
    </svg>
  );
}

export default function MathSection() {
  const S = SC;
  return (
    <section className="sec math" id="math">
      <div className="in center">
        <div className="head">
          <Reveal><span className="eyebrow"><i />The math<b>07</b></span></Reveal>
          <Words lines={["Three rules", "~behind the numbers."]} />
          <Reveal delay={0.15}><p className="lede">Same example throughout: {usd(P0, 0)} deposited, {usd(EX.credit)} lost, {usd(EX.obligation)} owed with the 5% fee.</p></Reveal>
        </div>
        <div className="math-grid">
          <Reveal className="mcard">
            <span className="k">1 · Paid out, not compounded</span>
            <div className="eq"><i>r</i> = ln(1 + APY)</div>
            <PlotCash />
            <p>APY assumes yield is reinvested. Serein sends every bit of yield to what you owe instead, so nothing compounds. We count only what is actually paid out.</p>
            <div className="res"><span>{S.base.rate.toFixed(2)}% APY on {usd(P0, 0)}</span><b>{usd(S.base.annual_yield_usd)} a year</b></div>
          </Reveal>
          <Reveal className="mcard" delay={0.1}>
            <span className="k">2 · A loss becomes time</span>
            <div className="eq"><i>T</i> = <i>D</i> ÷ (<i>P</i> · <i>r</i>)</div>
            <PlotTime />
            <p>Time to unlock is what you owe divided by what your collateral earns. Half the yield means twice the wait.</p>
            <div className="res"><span>Each $100 lost, at last year&apos;s yield</span><b>{S.base.months_per_100_usd.toFixed(2)} months</b></div>
          </Reveal>
          <Reveal className="mcard" delay={0.2}>
            <span className="k">3 · What you owe never grows</span>
            <div className="eq">d<i>D</i>/d<i>t</i> = <i>b</i>·<i>D</i> − <i>P</i>·<i>r</i></div>
            <PlotSpiral />
            <p>Debt with interest can grow faster than the yield and never clear. Serein charges one flat 5% fee instead, so any yield above zero pays it off.</p>
            <div className="res"><span>With interest, debts above this never clear</span><b>{usd(S.stress.spiral_threshold_credit)}</b></div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}
