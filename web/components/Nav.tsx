"use client";

import { useMotionValueEvent, useScroll } from "motion/react";
import { useState } from "react";
import { Mark } from "./icons";
import ThemeToggle from "./ThemeToggle";

export default function Nav() {
  const { scrollY } = useScroll();
  const [solid, setSolid] = useState(false);
  useMotionValueEvent(scrollY, "change", (v) => setSolid(v > 160));
  return (
    <header className={`nav${solid ? " solid" : ""}`}>
      <nav className="nav-inner" aria-label="Primary">
        <a className="logo" href="#top"><Mark />Serein</a>
        <div className="nav-links">
          <a href="#how">How it works</a>
          <a href="#markets">Markets</a>
          <a href="#demo">Calculator</a>
          <a href="#yield">Yield</a>
          <a href="#faq">FAQ</a>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <ThemeToggle />
          {!solid && <a className="btn btn-white" href="#faq">Risks</a>}
          <a className="btn btn-ink" href="/app">Launch app</a>
        </div>
      </nav>
    </header>
  );
}
