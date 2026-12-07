"use client";

import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { CountUp, EASE, Reveal, Words } from "./motion";
import { ProtocolLogo } from "./icons";
import { DAILY, K, MON, fmtDay, fmtMon, genDate, kamino } from "@/lib/serein";

function YieldChart() {
  const host = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // 7-day trailing average of the daily supply APY
  const pts = useMemo(() => DAILY.map((p, i) => {
    const s = DAILY.slice(Math.max(0, i - 6), i + 1);
    return { t: Date.parse(p[0] + "T00:00:00Z"), v: s.reduce((a, b) => a + b[1], 0) / s.length, d: p[0] };
  }), []);

  const h = 320, narrow = w < 520;
  const m = { l: 34, r: narrow ? 10 : 70, t: 24, b: 26 };
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const ymax = Math.ceil(Math.max(...pts.map((p) => p.v)) / 5) * 5;
  const x = (t: number) => m.l + ((t - t0) / (t1 - t0)) * (w - m.l - m.r);
  const y = (v: number) => h - m.b - (v / ymax) * (h - m.t - m.b);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.v).toFixed(1)}`).join("");
  const fl = K.rolling90.p10;
  const peak = pts.reduce((a, b) => (b.v > a.v ? b : a));
  const trough = pts.filter((p) => p.d >= "2026-01-01").reduce((a, b) => (b.v < a.v ? b : a));
  const ticks: { t: number; label: string }[] = [];
  const d = new Date(t0);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  while (+d <= t1) {
    if (d.getUTCMonth() % (narrow ? 6 : 3) === 0) ticks.push({ t: +d, label: `${MON[d.getUTCMonth()]} ${String(d.getUTCFullYear()).slice(2)}` });
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  const hp = hover != null ? pts[hover] : null;

  return (
    <div className="chart" ref={host} aria-label={`Kamino USDC supply rate, ${fmtMon(K.from)} to ${fmtMon(K.to)}. Peak ${peak.v.toFixed(1)}% in ${fmtMon(peak.d)}, low ${trough.v.toFixed(1)}% in ${fmtMon(trough.d)}, low case ${fl.toFixed(2)}%.`} role="img">
      {w > 0 && (
        <svg viewBox={`0 0 ${w} ${h}`}>
          <defs>
            <linearGradient id="yl-line" gradientUnits="userSpaceOnUse" x1={m.l} x2={w - m.r} y1={0} y2={0}>
              <stop offset="0" stopColor="#3A6BFF" /><stop offset=".35" stopColor="#8A5CF6" /><stop offset=".68" stopColor="#EC4899" /><stop offset="1" stopColor="#FF7A3D" />
            </linearGradient>
            <linearGradient id="yl-area" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor="#8A5CF6" stopOpacity=".16" /><stop offset="1" stopColor="#8A5CF6" stopOpacity="0" /></linearGradient>
          </defs>
          {Array.from({ length: ymax / 5 + 1 }, (_, i) => i * 5).map((v) => (
            <g key={v}>
              <line x1={m.l} x2={w - m.r} y1={y(v)} y2={y(v)} style={{ stroke: "var(--line)" }} />
              <text x={m.l - 8} y={y(v) + 3.5} textAnchor="end">{v}%</text>
            </g>
          ))}
          {ticks.map((tk) => <text key={tk.t} x={x(tk.t)} y={h - 6} textAnchor="middle">{tk.label}</text>)}
          <motion.path d={`${line}L${x(t1)} ${y(0)}L${x(t0)} ${y(0)}Z`} fill="url(#yl-area)" initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} transition={{ duration: 1.2, delay: 1.6 }} />
          <motion.path d={line} fill="none" stroke="url(#yl-line)" strokeWidth={2} strokeLinejoin="round" initial={{ pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true, margin: "-15%" }} transition={{ duration: 2.4, ease: [0.45, 0, 0.2, 1] }} />
          <motion.line x1={m.l} y1={y(fl)} y2={y(fl)} stroke="#F2542D" strokeWidth={1.5} strokeDasharray="5 4" initial={{ x2: m.l }} whileInView={{ x2: w - m.r }} viewport={{ once: true }} transition={{ duration: 1.2, ease: EASE, delay: 1.9 }} />
          <motion.g initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} transition={{ duration: 0.6, delay: 2.4 }}>
            {narrow ? (
              <text x={w - m.r} y={y(fl) - 6} textAnchor="end" className="lbl">Low case {fl.toFixed(2)}%</text>
            ) : (
              <>
                <text x={w - m.r + 8} y={y(fl) - 2} className="lbl">Low case</text>
                <text x={w - m.r + 8} y={y(fl) + 11}>{fl.toFixed(2)}%</text>
              </>
            )}
            <circle cx={x(peak.t)} cy={y(peak.v)} r={4} strokeWidth={2} style={{ fill: "var(--ink)", stroke: "var(--surface)" }} />
            <text x={x(peak.t) + 10} y={y(peak.v) + 4} className="lbl">{fmtMon(peak.d)} · {peak.v.toFixed(1)}%</text>
            <circle cx={x(trough.t)} cy={y(trough.v)} r={4} fill="#F2542D" strokeWidth={2} style={{ stroke: "var(--surface)" }} />
            <text x={x(trough.t)} y={y(trough.v) + 20} textAnchor="middle" className="lbl">{fmtMon(trough.d)} · {trough.v.toFixed(1)}%</text>
          </motion.g>
          {hp && (
            <g>
              <line x1={x(hp.t)} x2={x(hp.t)} y1={m.t} y2={h - m.b} style={{ stroke: "var(--soft)" }} />
              <circle cx={x(hp.t)} cy={y(hp.v)} r={4} strokeWidth={2} style={{ fill: "var(--ink)", stroke: "var(--surface)" }} />
            </g>
          )}
          <rect x={m.l} y={0} width={Math.max(0, w - m.l - m.r)} height={h} fill="transparent" tabIndex={0}
            onPointerMove={(e) => { const r = host.current!.getBoundingClientRect(); setHover(Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left - m.l) / (w - m.l - m.r)) * (pts.length - 1))))); }}
            onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)} onFocus={() => setHover(pts.length - 1)}
            onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setHover((v) => Math.max(0, Math.min(pts.length - 1, (v ?? pts.length - 1) + (e.key === "ArrowRight" ? 7 : -7)))); } }} />
        </svg>
      )}
      {hp && <div className="tip" style={{ left: Math.max(60, Math.min(w - 60, x(hp.t))), top: y(hp.v) }}><b>{hp.v.toFixed(2)}%</b> · {fmtDay(hp.d)}</div>}
    </div>
  );
}

export default function YieldSection() {
  return (
    <section className="sec" id="yield">
      <div className="in">
        <div className="yield-grid">
          <div className="head">
            <Reveal><span className="eyebrow"><i />Real yield<b>06</b></span></Reveal>
            <Words lines={["Real yield.", "~Sized for bad days."]} />
            <Reveal delay={0.15}><p className="lede">USDC rates on Solana swing a lot. Serein sizes your margin as if rates stay low, then pays it back with whatever the market actually pays.</p></Reveal>
          </div>
          <Reveal delay={0.1}>
            <div className="chart-card">
              <div className="cc-h"><b><ProtocolLogo slug="kamino" token="USDC" name="Kamino" size={24} />Kamino USDC supply rate</b><span>7-day average · {fmtMon(K.from)} – {fmtMon(K.to)}</span></div>
              <YieldChart />
              <p className="src">Source: Kamino public API and DefiLlama, {genDate}. Token rewards excluded.</p>
            </div>
          </Reveal>
        </div>
        <div className="stats">
          <div className="st"><b><CountUp value={kamino.apy} format={(v) => v.toFixed(2) + "%"} /></b><span>Kamino USDC supply rate today</span></div>
          <div className="st"><b><CountUp value={K.trailing["365d"]} format={(v) => v.toFixed(2) + "%"} /></b><span>Realized over the last 12 months</span></div>
          <div className="st"><b className="loss"><CountUp value={K.rolling90.p10} format={(v) => v.toFixed(2) + "%"} /></b><span>Low rate we size margin at: the worst 10% of quarters</span></div>
          <div className="st"><b><CountUp value={K.days} format={(v) => Math.round(v).toLocaleString("en-US")} /></b><span>Days of rate history behind every number</span></div>
        </div>
      </div>
    </section>
  );
}
