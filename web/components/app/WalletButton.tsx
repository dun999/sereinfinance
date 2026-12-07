"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState } from "react";
import { EASE } from "../motion";
import { short } from "@/lib/fmt";

const GET = [
  { name: "Phantom", href: "https://phantom.com/download" },
  { name: "Solflare", href: "https://solflare.com/download" },
  { name: "Backpack", href: "https://backpack.app/download" },
];

export default function WalletButton() {
  const { wallets, select, publicKey, wallet, disconnect, connecting } = useWallet();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const installed = wallets.filter((w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable);

  useEffect(() => { if (publicKey) setOpen(false); }, [publicKey]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open]);

  if (publicKey) {
    return (
      <div className="wbtn-wrap">
        <button type="button" className="wbtn on" onClick={() => setMenu((v) => !v)} aria-expanded={menu}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {wallet && <img src={wallet.adapter.icon} alt="" width={18} height={18} />}
          <span className="num">{short(publicKey)}</span>
        </button>
        {menu && (
          <div className="wmenu" role="menu">
            <button type="button" role="menuitem" onClick={() => { navigator.clipboard?.writeText(publicKey.toBase58()); setMenu(false); }}>Copy address</button>
            <button type="button" role="menuitem" onClick={() => { disconnect(); setMenu(false); }}>Disconnect</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <>
      <button type="button" className="btn btn-ink wbtn" onClick={() => setOpen(true)}>{connecting ? "Connecting…" : "Connect wallet"}</button>
      <AnimatePresence>
        {open && (
          <motion.div className="wmodal-bg" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setOpen(false)}>
            <motion.div className="wmodal" role="dialog" aria-modal="true" aria-label="Connect a wallet" onClick={(e) => e.stopPropagation()}
              initial={{ opacity: 0, y: 24, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12 }} transition={{ duration: 0.35, ease: EASE }}>
              <h3>Connect a wallet</h3>
              <p>Switch your wallet to <b>Devnet</b>. Serein uses test USDC only.</p>
              {installed.length > 0 ? (
                <div className="wlist">
                  {installed.map((w) => (
                    <button key={w.adapter.name} type="button" onClick={() => select(w.adapter.name)}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={w.adapter.icon} alt="" width={28} height={28} />
                      <span>{w.adapter.name}</span><em>Detected</em>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="wlist">
                  <p className="wnone">No Solana wallet found in this browser. Install one, then reload.</p>
                  {GET.map((g) => <a key={g.name} href={g.href} target="_blank" rel="noopener noreferrer"><span>{g.name}</span><em>Install</em></a>)}
                </div>
              )}
              <button type="button" className="wclose" onClick={() => setOpen(false)} aria-label="Close">×</button>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
