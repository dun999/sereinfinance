"use client";

import { motion, useScroll, useTransform } from "motion/react";
import { useRef } from "react";
import { WaveField } from "./textures";
import { EASE, Words } from "./motion";
import { ProtocolLogo, SolanaLogo } from "./icons";
import { marquee } from "@/lib/serein";

function Marquee() {
  const items = [...marquee, ...marquee];
  return (
    <div className="marquee" aria-label="Current stablecoin supply rates on Solana">
      <div className="marquee-track">
        {items.map((m, i) => (
          <div className="marquee-item" key={i} aria-hidden={i >= marquee.length}>
            <ProtocolLogo slug={m.slug} token={m.asset} name={m.name} size={30} />
            <b>{m.name}</b>
            <span className="rate num">{m.asset} {m.apy.toFixed(2)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Hero() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });
  const copyY = useTransform(scrollYProgress, [0, 1], [0, -140]);
  const copyO = useTransform(scrollYProgress, [0, 0.5], [1, 0]);
  const wavesY = useTransform(scrollYProgress, [0, 1], [0, 120]);

  return (
    <section ref={ref} className="hero" id="top">
      <motion.div style={{ position: "absolute", inset: 0, y: wavesY }} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 1.6, ease: EASE, delay: 0.2 }}>
        <WaveField className="hero-waves" from={0.57} to={1.04} lines={48} alpha={0.55} amp={0.06} />
      </motion.div>
      <motion.div className="hero-copy in" style={{ y: copyY, opacity: copyO }}>
        <motion.span className="eyebrow hero-pill" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: EASE }}>
          <SolanaLogo size={14} />Yield-backed perps on Solana
        </motion.span>
        <Words as="h1" lines={["Trade and leverage", "~your future yield."]} delay={0.1} />
        <motion.p className="lede" initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, ease: EASE, delay: 0.55 }}>
          Trade with your future yield. Lose, and the yield pays it back. Your collateral is never liquidated.
        </motion.p>
      </motion.div>
      <motion.div className="hero-foot" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 1, delay: 0.9 }}>
        <p>Live USDC yield on Solana</p>
        <Marquee />
      </motion.div>
    </section>
  );
}
