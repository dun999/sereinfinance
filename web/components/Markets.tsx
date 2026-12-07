"use client";

import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { EASE, Reveal, Words } from "./motion";
import { HexField } from "./textures";
import { TokenIcon } from "./icons";
import { EX, P0, usd } from "@/lib/serein";
import { MARGIN, OWE_MULT, POSITIONS, pnl, timeCost, wipeout, type Position } from "@/lib/positions";

const AssetIcon = ({ p }: { p: Position }) => <span className="asset-ic"><TokenIcon symbol={p.base} size={26} /></span>;
const TabIcon = ({ p }: { p: Position }) => <TokenIcon symbol={p.base} size={16} />;
const signed = (v: number) => (v >= 0 ? "+" : "−") + usd(Math.abs(v));
const pctS = (m: number) => (m > 0 ? "+" : m < 0 ? "−" : "") + Math.abs(m * 100).toFixed(0) + "%";

/** P&L of the position across underlying moves, floored at the margin. Same y-scale for every tab. */
function Payoff({ p }: { p: Position }) {
  const host = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hx, setHx] = useState<number | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const h = 300, m = { l: 8, r: 8, t: 22, b: 24 };
  const X = 0.4, yMax = MARGIN * 3 * X * 1.04, yMin = -MARGIN * 1.18;
  const sx = (v: number) => m.l + ((v + X) / (2 * X)) * (w - m.l - m.r);
  const sy = (v: number) => m.t + ((yMax - v) / (yMax - yMin)) * (h - m.t - m.b);
  const N = 160;
  const pts = Array.from({ length: N + 1 }, (_, i) => -X + (2 * X * i) / N);
  const d = pts.map((v, i) => `${i ? "L" : "M"}${sx(v).toFixed(1)} ${sy(pnl(p, v)).toFixed(1)}`).join("");
  const fav = p.side === "long" ? 0.1 : -0.1;
  const wipe = (p.side === "long" ? -1 : 1) * wipeout(p);
  const hv = hx == null ? null : Math.max(-X, Math.min(X, -X + ((hx - m.l) / (w - m.l - m.r)) * 2 * X));
  const hp = hv == null ? 0 : pnl(p, hv);

  return (
    <div ref={host} style={{ position: "relative" }}
      role="img" aria-label={`${p.ticker} ${p.side} ${p.lev}x: a 10% move your way earns ${signed(pnl(p, fav))}; the position is wiped out at a ${pctS(wipe)} move, losing ${usd(MARGIN)}.`}>
      {w > 0 && (
        <svg className="payoff" viewBox={`0 0 ${w} ${h}`} height={h}>
          <defs>
            <clipPath id="pay-up"><rect x={0} y={0} width={w} height={sy(0)} /></clipPath>
            <clipPath id="pay-dn"><rect x={0} y={sy(0)} width={w} height={h} /></clipPath>
          </defs>
          {[-0.4, -0.2, 0, 0.2, 0.4].map((v) => (
            <g key={v}>
              <line x1={sx(v)} x2={sx(v)} y1={m.t} y2={h - m.b} stroke="rgba(255,255,255,.06)" />
              <text x={sx(v)} y={h - 6} textAnchor={v === -0.4 ? "start" : v === 0.4 ? "end" : "middle"}>{pctS(v)}</text>
            </g>
          ))}
          <line x1={m.l} x2={w - m.r} y1={sy(0)} y2={sy(0)} stroke="rgba(255,255,255,.22)" />
          <line x1={m.l} x2={w - m.r} y1={sy(-MARGIN)} y2={sy(-MARGIN)} stroke="#ff8a6b" strokeOpacity={0.55} strokeDasharray="4 4" />
          <text x={w - m.r} y={sy(-MARGIN) + 15} textAnchor="end" className="lbl">Max loss = your margin, {usd(MARGIN)}</text>
          <text x={m.l} y={sy(0) - 7}>$0</text>
          <g key={p.key}>
            <motion.path d={d} fill="none" stroke="#4fd38e" strokeWidth={2.2} clipPath="url(#pay-up)" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.1, ease: EASE }} />
            <motion.path d={d} fill="none" stroke="#ff8a6b" strokeWidth={2.2} clipPath="url(#pay-dn)" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.1, ease: EASE }} />
            <motion.g initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.9, duration: 0.4 }}>
              <circle cx={sx(fav)} cy={sy(pnl(p, fav))} r={4.5} fill="#4fd38e" stroke="#1b1b1f" strokeWidth={2} />
              <text x={sx(fav) + (fav > 0 ? -10 : 10)} y={sy(pnl(p, fav)) - 10} textAnchor={fav > 0 ? "end" : "start"} className="lbl">10% your way {signed(pnl(p, fav))}</text>
              {Math.abs(wipe) <= X && (
                <>
                  <circle cx={sx(wipe)} cy={sy(-MARGIN)} r={4.5} fill="#ff8a6b" stroke="#1b1b1f" strokeWidth={2} />
                  <text x={sx(wipe)} y={sy(-MARGIN) + 17} textAnchor="middle" className="lbl">wiped out at {pctS(wipe)}</text>
                </>
              )}
            </motion.g>
          </g>
          {hv != null && (
            <g>
              <line x1={sx(hv)} x2={sx(hv)} y1={m.t} y2={h - m.b} stroke="rgba(255,255,255,.3)" />
              <circle cx={sx(hv)} cy={sy(hp)} r={4.5} fill={hp >= 0 ? "#4fd38e" : "#ff8a6b"} stroke="#1b1b1f" strokeWidth={2} />
            </g>
          )}
          <rect x={m.l} y={0} width={Math.max(0, w - m.l - m.r)} height={h} fill="transparent" tabIndex={0} aria-label="Explore the payoff: use arrow keys"
            onPointerMove={(e) => setHx(e.clientX - host.current!.getBoundingClientRect().left)} onPointerLeave={() => setHx(null)}
            onFocus={() => setHx(sx(fav))} onBlur={() => setHx(null)}
            onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setHx((v) => Math.max(m.l, Math.min(w - m.r, (v ?? sx(0)) + (e.key === "ArrowRight" ? 1 : -1) * (w - m.l - m.r) / 40))); } }} />
        </svg>
      )}
      {hv != null && (
        <div className="tip" style={{ left: Math.max(80, Math.min(w - 80, sx(hv))), top: sy(hp) }}>
          {p.ticker} {pctS(Math.round(hv * 100) / 100)} · <b>{signed(hp)}</b>
          {hp < 0 && <><br />≈ {timeCost(-hp).toFixed(1)} months of yield</>}
        </div>
      )}
    </div>
  );
}

export default function Markets() {
  const [k, setK] = useState(0);
  const p = POSITIONS[k];
  const fav = p.side === "long" ? 0.1 : -0.1;
  const up = pnl(p, fav), dn = pnl(p, -fav);
  return (
    <section className="sec dark trade" id="markets">
      <HexField className="trade-tex" r={18} dark strength={0.55} />
      <div className="in center">
        <div className="head">
          <Reveal><span className="eyebrow"><i />Markets<b>04</b></span></Reveal>
          <Words lines={["One perps account.", "~Three markets."]} />
          <Reveal delay={0.15}><p className="lede">SOL, BTC and ETH perpetuals on Solana, from one cross-margin account. One example trade in each, using the same {usd(EX.credit)} of margin.</p></Reveal>
        </div>

        <Reveal delay={0.2}>
          <div className="tabs" role="tablist" aria-label="Market">
            {POSITIONS.map((q, i) => (
              <button key={q.key} type="button" role="tab" aria-selected={i === k} aria-controls="position-panel" onClick={() => setK(i)}>
                {i === k && <motion.span layoutId="tabpill" className="pillbg" transition={{ type: "spring", stiffness: 420, damping: 36 }} />}
                <TabIcon p={q} />{q.tab}
              </button>
            ))}
          </div>
        </Reveal>

        <Reveal delay={0.25} className="position-wrap">
          <div className="position" id="position-panel" role="tabpanel">
            <AnimatePresence mode="wait">
              <motion.div key={p.key} className="pos-l" initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.35, ease: EASE }}>
                <div className="pos-asset">
                  <AssetIcon p={p} />
                  <div><b>{p.ticker}</b><span>{p.name}</span></div>
                  <span className={`side-tag ${p.side}`}>{p.side} {p.lev}×</span>
                </div>
                <div className="pos-rows num">
                  <div><span>Margin</span><b>{usd(MARGIN)}</b></div>
                  <div><span>Position size</span><b>{usd(MARGIN * p.lev)}</b></div>
                  <div><span>10% move your way</span><b className="gain">{signed(up)}</b></div>
                  <div><span>10% move against you</span><b className="loss">{signed(dn)}</b></div>
                  <div><span>Time that costs you</span><b>{timeCost(-dn).toFixed(1)} months of yield</b></div>
                  <div><span>Worst case</span><b>owe {usd(MARGIN * OWE_MULT)} · {timeCost(MARGIN).toFixed(1)} mo</b></div>
                </div>
                <p className="pos-note">{p.venue}. Example only: not a price quote, fees ignored. Your {usd(P0, 0)} collateral is never used to cover it.</p>
              </motion.div>
            </AnimatePresence>
            <div className="pos-r">
              <h4>Profit and loss by move <span>underlying price change</span></h4>
              <Payoff p={p} />
              <div className="pay-legend"><span><i className="g" />Profit</span><span><i className="l" />Loss, paid back by yield</span><span className="hint">Hover or use arrow keys to explore</span></div>
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
