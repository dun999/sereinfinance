"use client";

import { AnimatePresence, motion, useInView } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CountUp, EASE, Reveal, Words } from "./motion";
import { HexField } from "./textures";
import { HandCoins, HourglassMedium, ProtocolLogo, ShieldCheck, TokenIcon } from "./icons";
import { chroma } from "@/lib/chroma";
import { EX, K, P0, SC, addMonths, feeRate, jupiter, kamino, maxMargin, monthlyYield, months, usd } from "@/lib/serein";
import { POSITIONS } from "@/lib/positions";

function FragDeposit() {
  return (
    <div className="frag">
      <div className="frag-h"><ProtocolLogo slug="kamino" token="USDC" name="Kamino" size={34} /><div><b>Deposit</b><span>Yield vault · Kamino</span></div></div>
      <div className="frag-b">
        <div className="amt"><TokenIcon symbol="USDC" size={26} /><CountUp value={P0} format={(v) => Math.round(v).toLocaleString("en-US")} duration={1.2} /> <small>USDC</small></div>
        <div className="opt on"><span className="l"><i className="rd" /><ProtocolLogo slug="kamino" name="Kamino" size={20} />Kamino · Main market</span><b className="num">{kamino.apy.toFixed(2)}%</b></div>
        <div className="opt"><span className="l"><i className="rd" /><ProtocolLogo slug="jupiter-lend" name="Jupiter Lend" size={20} />Jupiter Lend · Earn</span><b className="num">{jupiter.apy.toFixed(2)}%</b></div>
        <span className="badge"><ShieldCheck weight="fill" />Never used to cover a trade</span>
      </div>
    </div>
  );
}

function FragQuote() {
  const [on, setOn] = useState(1);
  useEffect(() => {
    const t = window.setInterval(() => setOn((v) => (v + 1) % 3), 1600);
    return () => window.clearInterval(t);
  }, []);
  const rows = [250, 600, 1000].map((v) => [v, months(v * (1 + feeRate), P0, K.rolling90.p10 / 100)] as const);
  return (
    <div className="frag">
      <div className="frag-h"><span className="ic"><HandCoins /></span><div><b>Margin offer</b><span>Any amount up to {usd(maxMargin(P0))}</span></div></div>
      <div className="frag-b num">
        {rows.map(([v, w], i) => (
          <div key={v} className={`opt${i === on ? " on" : ""}`}><span className="l"><i className="rd" />{usd(v, 0)} of margin</span><b>{w.toFixed(1)} mo</b></div>
        ))}
        <span className="badge">Unlocks if all of it is lost · {K.rolling90.p10.toFixed(2)}% yield</span>
      </div>
    </div>
  );
}

const assetIcon = (base: string, size = 22) => <TokenIcon symbol={base} size={size} />;

function FragTrade() {
  const [on, setOn] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setOn((v) => (v + 1) % 3), 1600);
    return () => window.clearInterval(t);
  }, []);
  return (
    <div className="frag">
      <div className="frag-h">
        <span className="stack">{POSITIONS.map((p) => <span key={p.key} className="stack-i">{assetIcon(p.base, 16)}</span>)}</span>
        <div><b>Perps account</b><span>Holds {usd(EX.credit)} of margin</span></div>
      </div>
      <div className="frag-b num">
        {POSITIONS.map((p, i) => (
          <div key={p.key} className={`opt${i === on ? " on" : ""}`}>
            <span className="l"><span className="mini-ic">{assetIcon(p.base, 18)}</span><span><b>{p.ticker}</b></span></span>
            <span className={`side-tag ${p.side}`}>{p.side} {p.lev}×</span>
          </div>
        ))}
        <div className="kv"><span>Most you can lose</span><b>{usd(EX.credit)}</b></div>
        <div className="kv"><span>Withdraw to wallet</span><b>After repaying</b></div>
      </div>
    </div>
  );
}

function FragRecover() {
  const share = ((monthlyYield * 4) / EX.obligation) * 100;
  const T = Math.round(SC.base.months_to_release);
  return (
    <div className="frag">
      <div className="frag-h"><span className="ic"><HourglassMedium /></span><div><b>Payback</b><span>Yield pays it back every day</span></div></div>
      <div className="frag-b num">
        <div className="kv"><span>Paid after 4 months</span><b>{usd(monthlyYield * 4)} of {usd(EX.obligation)}</b></div>
        <div className="prog"><motion.i initial={{ width: 0 }} animate={{ width: `${share}%` }} transition={{ duration: 1.4, ease: EASE, delay: 0.2 }} /></div>
        <div className="ledger">
          {Array.from({ length: 24 }, (_, i) => (
            <motion.i key={i} initial={{ backgroundColor: "rgba(128,128,128,0.16)" }} animate={{ backgroundColor: i < T ? chroma(i / T) : "rgba(128,128,128,0.16)" }} transition={{ delay: 0.2 + i * 0.04 }} />
          ))}
        </div>
        <div className="kv"><span>Collateral unlocks</span><b>{addMonths(SC.base.months_to_release)}</b></div>
      </div>
    </div>
  );
}

const STEPS: { n: string; title: string; body: ReactNode; frag: () => ReactNode; label: string }[] = [
  { n: "01", title: "Deposit collateral", label: "Collateral", frag: () => <FragDeposit />,
    body: <>Your USDC is split across Kamino, Ethena and Jupiter Lend and starts earning right away. It is your collateral, and no trade can ever touch it.</> },
  { n: "02", title: "Get margin", label: "Margin", frag: () => <FragQuote />,
    body: <>Ask for any amount. Serein shows how long your yield takes to pay it back if the trade goes to zero. Liquidity providers fund it upfront. On {usd(P0, 0)}, you can get up to {usd(maxMargin(P0))}.</> },
  { n: "03", title: "Trade perps", label: "Perps account", frag: () => <FragTrade />,
    body: <>The margin lands in your perps account. Trade SOL, BTC and ETH on an on-chain order book on Solana. The most you can lose is that margin.</> },
  { n: "04", title: "Yield pays it back", label: "Payback", frag: () => <FragRecover />,
    body: <>Win, and profit pays back the margin at once. Lose, and your collateral&apos;s yield pays it down every day. Once it is paid, your collateral unlocks.</> },
];

function Step({ i, active, onActive }: { i: number; active: boolean; onActive: (i: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { margin: "-45% 0px -45% 0px" });
  useEffect(() => { if (inView) onActive(i); }, [inView, i, onActive]);
  const s = STEPS[i];
  return (
    <div ref={ref} className={`step${active ? " on" : ""}`}>
      <span className="step-n">{s.n}</span>
      <h3>{s.title}</h3>
      <p>{s.body}</p>
      <div className="step-frag">{s.frag()}</div>
    </div>
  );
}

export default function How() {
  const [active, setActive] = useState(0);
  const s = STEPS[active];
  return (
    <section className="sec how" id="how">
      <div className="in">
        <div className="head">
          <Reveal><span className="eyebrow"><i />How it works<b>03</b></span></Reveal>
          <Words lines={["Four steps.", "~Your collateral stays put."]} />
        </div>
        <div className="how-grid">
          <div className="steps">
            {STEPS.map((_, i) => <Step key={i} i={i} active={i === active} onActive={setActive} />)}
          </div>
          <div className="how-visual">
            <div className="how-sticky">
              <div className="stage">
                <HexField className="stage-tex" r={16} strength={0.75} />
                <AnimatePresence mode="wait">
                  <motion.div key={active} style={{ width: "100%", display: "grid", placeItems: "center" }}
                    initial={{ opacity: 0, y: 30, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -20, scale: 0.98 }}
                    transition={{ duration: 0.55, ease: EASE }}>
                    {s.frag()}
                  </motion.div>
                </AnimatePresence>
                <div className="stage-dots">{STEPS.map((_, i) => <i key={i} className={i === active ? "on" : ""} />)}</div>
                <span className="stage-label">{s.n} · {s.label}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
