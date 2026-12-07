"use client";

import { motion } from "motion/react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { EASE, Reveal, SpringNumber, Words } from "./motion";
import { HourglassMedium, Percent, ProtocolLogo, ShieldCheck } from "./icons";
import { WaveField } from "./textures";
import { chroma } from "@/lib/chroma";
import { P0, SC, addMonths, cashRate, feeRate, maxMargin, months, usd } from "@/lib/serein";

type ScenKey = keyof typeof SC;
const LEFT: ScenKey[] = ["stress", "floor", "base"];
const RIGHT: ScenKey[] = ["spot", "upside"];
const LABEL: Record<ScenKey, string> = { stress: "Worst month", floor: "Low case", base: "Last 12 months", spot: "Today", upside: "Strong quarter" };
const num = (s: string) => { const v = parseFloat(s.replace(/[^0-9.]/g, "")); return isFinite(v) ? v : 0; };
const money = (v: number) => (Math.round(v * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });

const useIsoLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

export default function Demo() {
  const [rate, setRate] = useState(SC.base.rate);
  const [pStr, setPStr] = useState(money(P0));
  const [mStr, setMStr] = useState("750");
  const hub = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const chipEls = useRef<(HTMLButtonElement | HTMLSpanElement | null)[]>([]);
  const [wires, setWires] = useState<string[]>([]);

  const measure = useCallback(() => {
    const h = hub.current, c = card.current;
    if (!h || !c) return;
    const hr = h.getBoundingClientRect(), cr = c.getBoundingClientRect();
    const out: string[] = [];
    chipEls.current.forEach((el) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      const left = r.right <= cr.left + 1;
      const sx = (left ? r.right : r.left) - hr.left, sy = r.top + r.height / 2 - hr.top;
      const ex = (left ? cr.left : cr.right) - hr.left;
      const ey = Math.min(Math.max(sy, cr.top - hr.top + 40), cr.bottom - hr.top - 40);
      const mx = (sx + ex) / 2;
      out.push(`M${sx.toFixed(1)} ${sy.toFixed(1)} C${mx.toFixed(1)} ${sy.toFixed(1)} ${mx.toFixed(1)} ${ey.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`);
    });
    setWires(out);
  }, []);
  useIsoLayout(() => {
    measure();
    const ro = new ResizeObserver(measure);
    if (hub.current) ro.observe(hub.current);
    return () => ro.disconnect();
  }, [measure]);

  const P = Math.min(num(pStr), 1e9), maxM = maxMargin(P);
  const margin = Math.min(num(mStr), maxM);
  const setP = (s: string) => { setPStr(s); const cap = maxMargin(Math.min(num(s), 1e9)); if (num(mStr) > cap) setMStr(money(Math.floor(cap))); };
  const apy = rate / 100, owe = margin * (1 + feeRate), T = owe > 0 ? months(owe, P, apy) : 0;
  const perMonth = (P * cashRate(apy)) / 12;
  let idx = 0;
  const chip = (k: ScenKey) => {
    const s = SC[k], i = idx++;
    return (
      <motion.button key={k} type="button" ref={(el) => { chipEls.current[i] = el; }} className="chip"
        aria-pressed={Math.abs(rate - s.rate) < 1e-6} onClick={() => setRate(s.rate)}
        initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} transition={{ duration: 0.6, ease: EASE, delay: 0.5 + i * 0.08 }}>
        <span className="q"><Percent weight="bold" /></span>{LABEL[k]} · {s.rate.toFixed(2)}%
      </motion.button>
    );
  };

  return (
    <section className="sec demo" id="demo">
      <WaveField className="demo-tex" from={0.15} to={1} lines={36} alpha={0.32} amp={0.08} />
      <div className="in center">
        <div className="head">
          <Reveal><span className="eyebrow"><i />Calculator<b>05</b></span></Reveal>
          <Words lines={["Losses become", "~months."]} />
          <Reveal delay={0.2}><p className="lede">Type your collateral and the margin you want. See when your collateral unlocks if all of it is lost, at any rate from Kamino&apos;s real history.</p></Reveal>
        </div>

        <div className="hub" ref={hub}>
          <svg className="wires" aria-hidden="true">
            {wires.map((d, i) => (
              <g key={i}>
                <motion.path d={d} initial={{ pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }} transition={{ duration: 1.1, ease: EASE, delay: 0.3 + i * 0.1 }} />
                <circle r="3"><animateMotion dur={`${2.6 + i * 0.35}s`} repeatCount="indefinite" path={d} /></circle>
              </g>
            ))}
          </svg>
          <div className="chips l">{LEFT.map((k) => chip(k))}</div>
          <motion.div className="rec" ref={card} initial={{ opacity: 0, y: 40 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.9, ease: EASE }} onAnimationComplete={measure}>
            <div className="rec-h">
              <div className="l"><span className="ic"><HourglassMedium /></span><div><b>Payback</b><span>Margin up to {usd(maxM)}</span></div></div>
              <span className="badge"><ProtocolLogo slug="kamino" name="Kamino" size={14} />Real Kamino data</span>
            </div>
            <div className="rec-b">
              <div className="calc-in">
                <label><span>Collateral</span><span className="fld"><i>$</i><input className="num" inputMode="decimal" value={pStr} onChange={(e) => setP(e.target.value)} onBlur={() => setPStr(money(P))} /></span></label>
                <label><span>Margin you want</span><span className="fld"><i>$</i><input className="num" inputMode="decimal" value={mStr} onChange={(e) => setMStr(e.target.value)} onBlur={() => setMStr(money(margin))} /></span></label>
              </div>
              <input type="range" aria-label="Margin" min={0} max={Math.max(1, Math.floor(maxM))} step={1} value={Math.round(margin)} onChange={(e) => setMStr(money(+e.target.value))} />
              <div className="row"><span>If all of it is lost, collateral unlocks</span><b>{T === 0 ? "now" : isFinite(T) ? `around ${addMonths(T)}` : "never, from yield alone"}</b></div>
              <div className="big" aria-live="polite">{isFinite(T) ? <SpringNumber value={T} format={(v) => v.toFixed(1)} /> : "∞"}<small>months</small></div>
              <div className="rledger" aria-hidden="true">
                {Array.from({ length: 36 }, (_, i) => <i key={i} style={{ transitionDelay: `${i * 12}ms`, background: i < Math.round(T) ? chroma(i / Math.max(1, Math.min(36, Math.round(T)))) : undefined }} />)}
              </div>
              <div className="row"><label htmlFor="apy">Vault yield (APY)</label><b className="num">{rate.toFixed(2)}%</b></div>
              <input id="apy" type="range" min={0.5} max={10} step={0.05} value={rate} onChange={(e) => setRate(+e.target.value)} />
            </div>
            <div className="rec-f num"><span>You owe <b>{usd(owe)}</b></span><span>Yield pays <b>{usd(perMonth)}</b>/mo</span></div>
          </motion.div>
          <div className="chips r">
            {RIGHT.map((k) => chip(k))}
            <motion.span ref={(el) => { chipEls.current[5] = el; }} className="chip note" initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} transition={{ duration: 0.6, ease: EASE, delay: 0.9 }}>
              <span className="q"><ShieldCheck weight="fill" /></span>Collateral stays {usd(P, 0)}
            </motion.span>
          </div>
        </div>
      </div>
    </section>
  );
}
