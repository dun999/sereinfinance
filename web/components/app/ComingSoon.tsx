"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { WaveField } from "../textures";
import { EASE } from "../motion";
import { Arrow, Mark } from "../icons";

export default function ComingSoon() {
  return (
    <main className="soon">
      <WaveField className="soon-waves" from={0.55} to={1.04} lines={46} alpha={0.55} amp={0.06} />
      <Link className="logo soon-logo" href="/"><Mark />Serein</Link>
      <motion.div className="soon-copy" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, ease: EASE }}>
        <span className="eyebrow"><i />The app</span>
        <h1>Coming soon.</h1>
        <p className="lede">Serein is being built on Solana devnet. Collateral, margin, perps trading and payback will open here once the protocol has been tested and audited.</p>
        <div className="ctas">
          <Link className="btn btn-ink" href="/#demo">Try the calculator <Arrow /></Link>
          <Link className="btn btn-white" href="/#how">How it works</Link>
        </div>
      </motion.div>
    </main>
  );
}
