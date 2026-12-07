"use client";

import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { WaveField } from "./textures";
import { EASE, Reveal, Words } from "./motion";
import { Arrow, Mark, Plus } from "./icons";
import { EX, SC, genDate, usd } from "@/lib/serein";

const QA: [string, string][] = [
  ["Can I lose my collateral?", "Not to a trade. Losses are owed to liquidity providers and paid back from yield, and no trade can take your collateral. It can still fall if the lending market itself loses money or if USDC depegs. Serein does not insure against those."],
  ["What if yield drops to zero?", `Then the wait gets longer. At the worst month on record (${SC.stress.rate.toFixed(2)}%), a full ${usd(EX.credit)} loss takes ${SC.stress.months_to_release.toFixed(1)} months to clear. At 0%, yield never pays it, so new margin pauses. You can always repay early from your own wallet.`],
  ["Who funds the margin, and why?", `Liquidity providers. Even if every trade loses, at last year's yield they earn ${SC.base.lp_irr.toFixed(2)}% a year, against ${SC.base.rate.toFixed(2)}% for lending the same USDC directly. Winning trades repay them within days.`],
  ["What can I trade?", `SOL, BTC and ETH perpetuals on an on-chain order book, from one cross-margin account, with Pyth prices and up to 10×, 25× and 20× leverage. The most you can lose is your margin, ${usd(EX.credit)} in our example. Your collateral is never used to cover it.`],
  ["When can I use it?", `Serein is live on Solana devnet with test funds. Mainnet comes after a security audit. Every yield number on this page is real Kamino and Jupiter Lend data from ${genDate}.`],
];

export function Faq() {
  const [open, setOpen] = useState(0);
  return (
    <section className="sec white" id="faq">
      <div className="in center">
        <div className="head">
          <Reveal><span className="eyebrow"><i />Questions<b>08</b></span></Reveal>
          <Words lines={["Straight answers."]} />
        </div>
        <div className="faq">
          {QA.map(([q, a], i) => (
            <div key={q} className={`qa${open === i ? " open" : ""}`}>
              <button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? -1 : i)}>
                {q}<span className="pm" aria-hidden="true"><Plus weight="bold" /></span>
              </button>
              <AnimatePresence initial={false}>
                {open === i && (
                  <motion.div className="ans" initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.45, ease: EASE }}>
                    <p>{a}</p>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="foot dark">
      <WaveField className="foot-tex" from={0.42} to={1.05} lines={44} alpha={0.7} amp={0.07} />
      <div className="in foot-top">
        <Words lines={["Trade with future yield.", "~Not your collateral."]} />
        <Reveal delay={0.3}><p className="lede">Your collateral keeps earning. You trade perps with what it will earn.</p></Reveal>
        <Reveal delay={0.4}>
          <div className="ctas">
            <a className="btn btn-white" href="#demo">Try the calculator <Arrow /></a>
            <a className="btn btn-glass" href="#how">How it works</a>
          </div>
        </Reveal>
      </div>
            <div className="foot-bottom">
        <div className="in">
          <div className="foot-cols">
            <div><div className="logo"><Mark size={24} dark />Serein</div><p>Perps on Solana, paid for by your yield.</p></div>
            <div><b>Product</b><a href="/app">App</a><a href="#how">How it works</a><a href="#demo">Calculator</a><a href="#markets">Markets</a></div>
            <div><b>Protocol</b><a href="#yield">Yield data</a><a href="#math">Math</a><a href="#faq">Risks</a></div>
            <div><b>Data</b><a href="https://defillama.com/yields?chain=Solana" target="_blank" rel="noopener noreferrer">DefiLlama yields</a><span>Kamino public API</span></div>
          </div>
          <div className="legal"><span>© 2026 Serein · Live on devnet</span><span>Numbers from {genDate}</span></div>
        </div>
      </div>
    </footer>
  );
}
