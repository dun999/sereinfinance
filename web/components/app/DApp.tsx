"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { EASE } from "../motion";
import { ArrowLeft, ArrowSquareOut, Eye, Mark } from "../icons";
import { AppProviders, useApp } from "./state";
import WalletButton from "./WalletButton";
import ThemeToggle from "../ThemeToggle";
import { AccountPanel, CreditPanel, FaucetPanel, LiquidityPanel, RecoveryPanel, VaultPanel, type Tab } from "./panels";
import { MarketPanel } from "./market";
import { useDerived } from "./derive";
import { CLUSTER, explorer } from "@/lib/app-config";
import { PROGRAM_ID } from "@serein/protocol";
import { short, usdc } from "@/lib/fmt";

const TABS: { k: Tab; label: string; title: string; sub: string }[] = [
  { k: "market", label: "Trade", title: "Trade", sub: "" },
  { k: "account", label: "Portfolio", title: "Portfolio", sub: "Your collateral, trading account, margin owed and unlock date." },
  { k: "vault", label: "Collateral", title: "Collateral", sub: "Split across Kamino, Ethena and Jupiter Lend. It earns yield and no trade can touch it." },
  { k: "credit", label: "Margin", title: "Margin", sub: "Trade with margin backed by what your collateral will earn." },
  { k: "recovery", label: "Payback", title: "Payback", sub: "Yield pays back what you owe. Then your collateral unlocks." },
  { k: "liquidity", label: "Liquidity", title: "Liquidity vault", sub: "Market-makes every book, backstops liquidations and funds trader margin." },
  { k: "faucet", label: "Faucet", title: "Faucet", sub: "Test tokens." },
];
const ALIAS: Record<string, Tab> = { markets: "market", trade: "market", overview: "account", portfolio: "account" };

function Toasts() {
  const { toasts, dismiss } = useApp();
  return (
    <div className="dtoasts" aria-live="polite">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div key={t.id} className={`dtoast ${t.kind}`} layout initial={{ opacity: 0, y: 16, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, x: 30 }} transition={{ duration: 0.3, ease: EASE }}>
            <i aria-hidden="true" />
            <div><b>{t.title}</b>{t.body && <span>{t.body}</span>}{t.href && <a href={t.href} target="_blank" rel="noopener noreferrer">View on explorer <ArrowSquareOut /></a>}</div>
            {t.kind !== "pending" && <button type="button" onClick={() => dismiss(t.id)} aria-label="Dismiss">×</button>}
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}

function Banner() {
  const { protocolError, loading, owner, watching, sol, user } = useApp();
  if (loading) return null;
  if (protocolError)
    return (
      <div className="dbanner warn">
        <b>Protocol not found on {CLUSTER}.</b>
        <span>The Serein program at <a href={explorer("address", PROGRAM_ID.toBase58())} target="_blank" rel="noopener noreferrer">{short(PROGRAM_ID)}</a> is not deployed or initialized yet. Screens show empty states until it is.</span>
      </div>
    );
  if (watching) return <div className="dbanner"><Eye /><b>Read-only view</b><span>of {owner ? short(owner) : ""}. Connect a wallet to act.</span></div>;
  if (owner && sol != null && sol < 0.005) return <div className="dbanner warn"><b>You need SOL for fees.</b><span>Get a little from <a href="https://faucet.solana.com" target="_blank" rel="noopener noreferrer">faucet.solana.com</a>, then mint test USDC.</span></div>;
  if (owner && user && !user.credit && !user.perp && user.usdcBalance === 0n) return <div className="dbanner"><b>Welcome.</b><span>Mint test USDC in Faucet, deposit it as Collateral, get Margin from its future yield, then trade.</span></div>;
  return null;
}

function TopBar({ tab, go }: { tab: Tab; go: (t: Tab) => void }) {
  const d = useDerived();
  const scale = d.cfg?.timeScale ?? 1;
  const badge: Partial<Record<Tab, string>> = {};
  if (d.positions.length) badge.market = String(d.positions.length);
  if (d.debt > 0n) badge.recovery = usdc(d.debt, 0);
  if (d.perp?.openOrders) badge.market = String(d.positions.length + d.perp.openOrders);
  return (
    <header className="tbar">
      <Link className="logo" href="/"><Mark size={22} />Serein</Link>
      <nav className="tnav" aria-label="App sections">
        {TABS.map((t) => (
          <button key={t.k} type="button" aria-current={tab === t.k ? "page" : undefined} onClick={() => go(t.k)}>
            {t.label}{badge[t.k] && <em className="num">{badge[t.k]}</em>}
          </button>
        ))}
      </nav>
      <div className="tbar-r">
        <ThemeToggle />
        <span className="dnet" title={scale > 1 ? `Devnet clock: yield accrues ${scale.toLocaleString()}× faster, so 1 minute ≈ 1 month` : undefined}>
          <i />{CLUSTER === "devnet" ? "Devnet" : "Localnet"}{scale > 1 && <small>yield: 1 min ≈ {(scale / 43_830).toFixed(scale % 43_830 ? 1 : 0)} mo</small>}
        </span>
        <WalletButton />
      </div>
    </header>
  );
}

function Shell() {
  const [tab, setTab] = useState<Tab>("market");
  useEffect(() => {
    const read = () => {
      const h = window.location.hash.slice(1);
      const t = (ALIAS[h] ?? h) as Tab;
      if (TABS.some((x) => x.k === t)) setTab(t);
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const go = (t: Tab) => { setTab(t); history.replaceState(null, "", `${window.location.search}#${t}`); window.scrollTo({ top: 0 }); };
  const meta = TABS.find((t) => t.k === tab)!;
  return (
    <div className={`dapp${tab === "market" ? " trading" : ""}`}>
      <TopBar tab={tab} go={go} />
      <main className={`dmain${tab === "market" ? " wide" : ""}`}>
        <Banner />
        <AnimatePresence mode="wait">
          <motion.div key={tab} className="dview" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.3, ease: EASE }}>
            {tab !== "market" && tab !== "account" && <div className="dtop"><h1>{meta.title}</h1><p>{meta.sub}</p></div>}
            {tab === "market" && <MarketPanel />}
            {tab === "account" && <AccountPanel />}
            {tab === "vault" && <VaultPanel />}
            {tab === "credit" && <CreditPanel />}
            {tab === "recovery" && <RecoveryPanel />}
            {tab === "liquidity" && <LiquidityPanel />}
            {tab === "faucet" && <FaucetPanel />}
          </motion.div>
        </AnimatePresence>
      </main>
      <footer className="dfoot">
        <span className="dfoot-on"><i />Online · Solana {CLUSTER}</span>
        <span>Test tokens only</span>
        <span className="dfoot-r">
          <a href={explorer("address", PROGRAM_ID.toBase58())} target="_blank" rel="noopener noreferrer">Program {short(PROGRAM_ID)} <ArrowSquareOut /></a>
          <Link href="/"><ArrowLeft /> Back to site</Link>
        </span>
      </footer>
      <Toasts />
    </div>
  );
}

export default function DApp() {
  return (
    <AppProviders>
      <Shell />
    </AppProviders>
  );
}
