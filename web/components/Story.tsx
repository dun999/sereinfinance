"use client";

import { motion, useScroll, useTransform } from "motion/react";
import { useRef } from "react";
import { CountUp, EASE, Reveal, ScrollText } from "./motion";
import { ChartLineUp, HandCoins, HourglassMedium, ListBullets, Mark, ProtocolLogo, SquaresFour, Vault } from "./icons";
import { chroma } from "@/lib/chroma";
import { EX, P0, PROJ, SC, dailyYield, genDate, kamino, monthlyYield, usd } from "@/lib/serein";

/** A collateral bar that loses a chunk as you scroll past it. */
function LossBar() {
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress: p } = useScroll({ target: ref, offset: ["start 0.85", "end 0.35"] });
  const lossShare = (EX.credit / P0) * 100;
  const y = useTransform(p, [0.35, 0.8], [0, 90]);
  const rotate = useTransform(p, [0.35, 0.8], [0, 14]);
  const opacity = useTransform(p, [0.55, 0.85], [1, 0]);
  const left = useTransform(p, [0.35, 0.6], [P0, P0 - EX.credit]);
  const leftText = useTransform(left, (v) => usd(v));
  return (
    <div className="lossbar" ref={ref}>
      <div className="lossbar-h"><span>Your collateral on a perps exchange</span><motion.b className="num">{leftText}</motion.b></div>
      <div className="lossbar-track" role="img" aria-label={`Collateral bar: ${usd(EX.credit)} of ${usd(P0)} is lost`}>
        <div className="lossbar-keep" style={{ width: `${100 - lossShare}%` }} />
        <motion.div className="lossbar-chunk" style={{ width: `${lossShare}%`, y, rotate, opacity }} />
      </div>
      <p className="lossbar-note">One liquidation: <b>−{usd(EX.credit)}</b>, gone for good, along with everything it would have earned.</p>
    </div>
  );
}

function FanSpark() {
  const W = 420, H = 140, pad = 6, top = EX.obligation;
  const fan = [{ month: 0, p10: top, p50: top, p90: top }, ...PROJ.fan.filter((f) => f.month <= 18)];
  const x = (m: number) => pad + (m / 18) * (W - 2 * pad);
  const y = (v: number) => H - pad - (v / top) * (H - 2 * pad - 6);
  const band = fan.map((f) => `${x(f.month)},${y(f.p90)}`).concat(fan.map((f) => `${x(f.month)},${y(f.p10)}`).reverse()).join(" ");
  const mid = fan.map((f, i) => `${i ? "L" : "M"}${x(f.month).toFixed(1)} ${y(f.p50).toFixed(1)}`).join("");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: "100%", height: 140 }} aria-hidden="true">
      {[0.25, 0.5, 0.75, 1].map((f) => <line key={f} x1={pad} x2={W - pad} y1={y(top * f)} y2={y(top * f)} style={{ stroke: "var(--line)" }} />)}
      <motion.polygon points={band} fill="#8A5CF6" initial={{ opacity: 0 }} whileInView={{ opacity: 0.12 }} viewport={{ once: true }} transition={{ duration: 1, delay: 0.8 }} />
      <motion.path d={mid} fill="none" stroke="#8A5CF6" strokeWidth={2} vectorEffect="non-scaling-stroke" initial={{ pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }} transition={{ duration: 1.8, ease: EASE, delay: 0.3 }} />
    </svg>
  );
}

function AppPreview() {
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress: p } = useScroll({ target: ref, offset: ["start end", "start 0.2"] });
  const rotateX = useTransform(p, [0, 1], [28, 0]);
  const scale = useTransform(p, [0, 1], [0.86, 1]);
  const y = useTransform(p, [0, 1], [60, 0]);
  const T = SC.base.months_to_release;
  return (
    <div className="in" ref={ref}>
      <div className="app-stage">
        <motion.div className="app" style={{ rotateX, scale, y }} role="img" aria-label={`Preview of the Serein app after a ${usd(EX.credit)} losing trade: collateral ${usd(P0)} untouched, ${usd(EX.obligation)} owed, unlocks in about ${T.toFixed(1)} months.`}>
          <div className="app-bar"><span className="dots"><i /><i /><i /></span><span className="url">app.serein.finance</span></div>
          <div className="app-body">
            <aside className="side">
              <div className="logo"><Mark size={22} />Serein</div>
              <div className="side-sec">General</div>
              {([["Overview", SquaresFour], ["Vault", Vault], ["Credit", HandCoins], ["Markets", ChartLineUp], ["Recovery", HourglassMedium], ["Activity", ListBullets]] as const).map(([t, I], i) => (
                <span key={t} className={`it${i === 0 ? " on" : ""}`}><I weight={i === 0 ? "fill" : "regular"} />{t}</span>
              ))}
            </aside>
            <div className="app-main">
              <div className="app-head">
                <div><b>Overview</b><span>Collateral, margin and payback in one place.</span></div>
                <div style={{ display: "flex", gap: 8 }}><span className="pill"><span className="live" />{genDate}</span><span className="pill dark">+ New draw</span></div>
              </div>
              <div className="kpis">
                <div className="kpi"><span><ProtocolLogo slug="kamino" name="Kamino" size={14} />Collateral</span><b><CountUp value={P0} format={(v) => usd(v)} /></b><em>Kamino USDC · {kamino.apy.toFixed(2)}%</em></div>
                <div className="kpi"><span>Owed to LPs</span><b className="loss"><CountUp value={EX.obligation} format={(v) => usd(v)} /></b><em>margin + 5% fee</em></div>
                <div className="kpi"><span>Unlocks in</span><b><CountUp value={T} format={(v) => v.toFixed(1) + " mo"} /></b><em>range {PROJ.recovery_months.p10}–{PROJ.recovery_months.p90} mo</em></div>
                <div className="kpi"><span>Yield this month</span><b><CountUp value={monthlyYield} format={(v) => usd(v)} /></b><em>all of it pays it back</em></div>
              </div>
              <div className="app-grid">
                <div className="panel"><div className="panel-h"><b>Left to pay back</b><span>10,000 simulated yield paths</span></div><FanSpark /></div>
                <div className="panel">
                  <div className="panel-h"><b>Months to unlock</b><span>1 square = 1 month</span></div>
                  <div className="ledger">
                    {Array.from({ length: 24 }, (_, i) => (
                      <motion.i key={i} initial={{ backgroundColor: "rgba(128,128,128,0.16)" }} whileInView={{ backgroundColor: i < Math.round(T) ? chroma(i / Math.round(T)) : "rgba(128,128,128,0.16)" }} viewport={{ once: true }} transition={{ delay: 0.4 + i * 0.05, duration: 0.3 }} />
                    ))}
                  </div>
                  <div className="acts num">
                    <div><span>Yield paid in</span><span className="p">+{usd(dailyYield)} today</span></div>
                    <div><span>SOL-PERP long closed</span><span className="n">−{usd(EX.credit)}</span></div>
                    <div><span>Margin received</span><span>{usd(EX.credit)}</span></div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </motion.div>
      </div>
      <p className="app-caption">The same {usd(EX.credit)} loss, on Serein. Your {usd(P0, 0)} stays yours. Yield pays it back in about {T.toFixed(1)} months.</p>
    </div>
  );
}

export default function Story() {
  return (
    <section className="story" id="story">
      <div className="in narrow">
        <div className="chapter">
          <Reveal><span className="eyebrow"><i />The problem<b>01</b></span></Reveal>
          <ScrollText text={`On a perps exchange, your collateral is what you lose. Post *${usd(P0, 0)},* and one bad trade can take *${usd(EX.credit)}* of it. That money is gone for good.`} />
          <Reveal><LossBar /></Reveal>
        </div>
        <div className="chapter">
          <Reveal><span className="eyebrow"><i />The idea<b>02</b></span></Reveal>
          <ScrollText text="Serein keeps your collateral out of the trade. It earns yield, and Serein gives you margin against that *future yield.* Win, and keep the profit. Lose, and the yield pays it back. *A loss costs time, not collateral.*" />
        </div>
      </div>
      <AppPreview />
    </section>
  );
}
