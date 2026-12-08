"use client";

import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { MARKETS, monthsToRepay } from "@serein/protocol";
import { fromUnits, pctPpm, realTime, signedUsdc, usdc } from "@/lib/fmt";
import { CHROMA, chroma } from "@/lib/chroma";
import { EASE } from "../motion";
import { ArrowSquareOut, ProtocolLogo, ShieldCheck } from "../icons";
import { useApp } from "./state";
import { px, sz, useDerived } from "./derive";
import { ActivityTabs, MarketIcon } from "./market";
import { AmountField, Card, Check, Empty, Kpi, Rows, Seg, TxButton, useAmount } from "./ui";

export type Tab = "market" | "account" | "vault" | "credit" | "recovery" | "liquidity" | "faucet";

const months = (m: number | null) => (m == null ? "Never at 0% yield" : m === 0 ? "Unlocked" : `${m.toFixed(1)} mo`);
const SLEEVE_LOGO: Record<string, { slug: string; token: string; source: string }> = {
  kamino: { slug: "kamino", token: "USDC", source: "Kamino API" },
  ethena: { slug: "ethena", token: "sUSDe", source: "DefiLlama" },
  "jupiter-lend": { slug: "jupiter-lend", token: "USDC", source: "DefiLlama" },
};
const SLEEVE_COLOR = [CHROMA[0], CHROMA[1], CHROMA[2]];

function Ledger({ filled, total = 36 }: { filled: number; total?: number }) {
  const n = Math.min(total, Math.ceil(filled));
  return (
    <div className="dledger" aria-label={`${filled.toFixed(1)} months of yield owed`}>
      {Array.from({ length: total }, (_, i) => <i key={i} style={{ background: i < n ? chroma(i / Math.max(1, n)) : undefined }} />)}
    </div>
  );
}

/** Stacked bar of the 50 / 20 / 30 collateral allocation. */
function Allocation() {
  const { protocol } = useApp();
  const sl = protocol?.strategy.sleeves ?? [];
  return (
    <div className="alloc" role="img" aria-label={sl.map((s) => `${s.name} ${s.weightPpm / 1e4}%`).join(", ")}>
      {sl.map((s, i) => (
        <motion.i key={s.key} style={{ background: SLEEVE_COLOR[i] }} initial={{ width: 0 }} animate={{ width: `${s.weightPpm / 1e4}%` }} transition={{ duration: 0.9, ease: EASE, delay: i * 0.08 }}>
          <span>{s.weightPpm / 1e4}%</span>
        </motion.i>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- Portfolio */
/** Deposit / Withdraw dialog, opened from the Portfolio header as on Hyperliquid and Lighter. */
function TransferModal({ mode, onClose }: { mode: "deposit" | "withdraw"; onClose: () => void }) {
  const d = useDerived();
  const { user, client, owner, run } = useApp();
  const [s, set, amt] = useAmount();
  const deposit = mode === "deposit";
  const perp = d.perp;
  const wallet = user?.usdcBalance ?? 0n;
  const withdrawable = d.debt > 0n ? 0n : perp?.withdrawableE6 ?? 0n;
  const max = deposit ? wallet : withdrawable;
  const flat = !!perp && perp.positions.length === 0 && perp.openOrders === 0;
  const label = deposit ? "Deposit USDC" : "Withdraw USDC";
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const blocked = deposit && wallet === 0n ? "No test USDC in your wallet. Use the Faucet."
    : !deposit && !perp ? "No trading account yet"
    : !deposit && d.debt > 0n ? "Margin is outstanding. Settle first." : null;
  const reason = blocked ?? (!amt ? "Enter an amount" : amt > max ? (deposit ? "More than your wallet holds" : "More than you can withdraw") : null);
  return (
    <div className="wmodal-bg" onClick={onClose}>
      <div className="wmodal xfer" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <h3>{deposit ? "Deposit" : "Withdraw"}</h3>
        <p>{deposit ? "Move test USDC from your wallet into your trading account." : "Move USDC from your trading account back to your wallet."}</p>
        <div className="xfer-f">
          <div className="xfer-l"><span>Amount</span><button type="button" onClick={() => set(fromUnits(max))}>Max: {usdc(max)}</button></div>
          <label className="xfer-in">
            <input autoFocus inputMode="decimal" placeholder="0.00" value={s} onChange={(e) => set(e.target.value.replace(/[^\d.]/g, ""))} />
            <span>USDC</span>
          </label>
        </div>
        <Rows rows={deposit
          ? [["Wallet balance", usdc(wallet)], ["Trading account", usdc(perp?.equityE6 ?? 0n)]]
          : [["Withdrawable", usdc(withdrawable)], ["Margin owed", usdc(d.debt), d.debt > 0n ? "loss" : undefined]]} />
        <TxButton label={label} full inline disabled={!!reason} reason={reason}
          onClick={async () => {
            if (!owner || !amt) return;
            if (await run(label, () => (deposit ? client.perpDepositIxs(owner, amt) : client.perpWithdrawIxs(owner, amt)))) onClose();
          }} />
        {!deposit && d.debt > 0n && (
          <div className="xfer-settle">
            <p>Settling pays back the margin advance from your trading account, then sends what is left to your wallet.</p>
            <TxButton label="Settle account" tone="white" full inline disabled={!flat || !perp || perp.collateralE6 <= 0n}
              reason={!flat ? "Close positions and orders first" : null}
              onClick={async () => { if (owner && (await run("Settle account", () => client.settleIxs(owner)))) onClose(); }} />
          </div>
        )}
        <button type="button" className="wclose" onClick={onClose} aria-label="Close">×</button>
      </div>
    </div>
  );
}

export function AccountPanel() {
  const d = useDerived();
  const { user, protocol } = useApp();
  const [xfer, setXfer] = useState<"deposit" | "withdraw" | null>(null);
  const perp = d.perp;
  const lpValue = protocol && user ? (user.lpBalance * protocol.liquidity.sharePriceE6) / 1_000_000n : 0n;
  const collateral = d.credit?.principalValueE6 ?? 0n;
  const realized = perp?.realizedPnlE6 ?? 0n;
  const taker = protocol?.config.takerFeePpm ?? 450, maker = protocol?.config.makerFeePpm ?? 150;
  return (
    <div className="pf">
      <header className="pf-head">
        <h1>Portfolio</h1>
        <div className="pf-acts">
          <button type="button" className="btn btn-white" onClick={() => setXfer("withdraw")}>Withdraw</button>
          <button type="button" className="btn btn-ink" onClick={() => setXfer("deposit")}>Deposit</button>
        </div>
      </header>
      <div className="pf-grid">
        <div className="pf-stack">
          <section className="pf-card">
            <h4>Volume traded</h4>
            <b className="pf-big num">{usdc(perp?.volumeE6 ?? 0n, 0)}</b>
            <a className="pf-link" href="#market">Open the trade page</a>
          </section>
          <section className="pf-card">
            <h4>Fees (taker / maker)</h4>
            <b className="pf-big num">{(taker / 1e4).toFixed(4)}% / {(maker / 1e4).toFixed(4)}%</b>
            <span className="pf-sub num">{usdc(perp?.feesPaidE6 ?? 0n)} paid so far</span>
          </section>
        </div>
        <section className="pf-card">
          <h4>Account</h4>
          <Rows rows={[
            ["Total equity", usdc(collateral + (perp?.equityE6 ?? 0n) + lpValue)],
            ["Trading equity", usdc(perp?.equityE6 ?? 0n)],
            ["Unrealized P&L", signedUsdc(d.openPnl), d.openPnl > 0n ? "gain" : d.openPnl < 0n ? "loss" : undefined],
            ["Realized P&L", signedUsdc(realized), realized > 0n ? "gain" : realized < 0n ? "loss" : undefined],
            ["Withdrawable", d.debt > 0n ? "$0.00 · settle first" : usdc(perp?.withdrawableE6 ?? 0n)],
            ["Liquidity vault", usdc(lpValue)],
          ]} />
        </section>
        <section className="pf-card">
          <h4>Collateral<span>earning {pctPpm(d.apyPpm)}</span></h4>
          <b className="pf-big num">{usdc(collateral)}</b>
          <Ledger filled={d.debt > 0n ? d.monthsLeft ?? 36 : 0} />
          <Rows rows={[
            ["Margin owed", usdc(d.debt), d.debt > 0n ? "loss" : undefined],
            ["Repaid by yield", usdc(d.repaid)],
            ["Unlocks", d.debt > 0n ? `${months(d.monthsLeft)}${d.monthsLeft ? ` · ≈ ${realTime(d.monthsLeft, d.timeScale)} on the demo clock` : ""}` : d.basis > 0n ? "Unlocked" : "–"],
          ]} />
        </section>
      </div>
      <div className="pf-activity"><ActivityTabs /></div>
      {xfer && <TransferModal mode={xfer} onClose={() => setXfer(null)} />}
    </div>
  );
}

/* ---------------------------------------------------------------- Collateral */
export function VaultPanel() {
  const d = useDerived();
  const { user, client, owner, run, protocol } = useApp();
  const [s, set, amt] = useAmount();
  const bal = user?.usdcBalance ?? 0n;
  const st = protocol?.strategy;
  const perp = d.perp;
  const canWithdraw = d.debt === 0n && d.positions.length === 0 && (perp?.collateralE6 ?? 0n) === 0n && (perp?.openOrders ?? 0) === 0 && d.basis > 0n;
  return (
    <div className="dgrid">
      <Card title="Collateral strategy" sub="Every deposit is split across three yield sources. Their combined yield backs your margin." className="span2">
        <div className="strat-kpis">
          <div><span>Blended APY</span><b className="num">{pctPpm(st?.blendedApyPpm ?? 0)}</b></div>
          <div><span>Low-case APY, used to size margin</span><b className="num">{pctPpm(st?.blendedFloorPpm ?? 0)}</b></div>
          <div><span>Strategy value</span><b className="num">{usdc(st?.totalValueE6 ?? 0n, 0)}</b></div>
        </div>
        <Allocation />
        <div className="sleeves">
          {(st?.sleeves ?? []).map((sl, i) => {
            const meta = SLEEVE_LOGO[sl.key];
            const earned = sl.valueE6 > sl.basisE6 ? sl.valueE6 - sl.basisE6 : 0n;
            return (
              <div className="sleeve" key={sl.key}>
                <header>
                  <ProtocolLogo slug={meta.slug} token={meta.token} name={sl.protocol} size={34} />
                  <div><b>{sl.name}</b><span><i style={{ background: SLEEVE_COLOR[i] }} />{sl.weightPpm / 1e4}% of collateral</span></div>
                  <em className="num">{pctPpm(sl.apyPpm)}</em>
                </header>
                <Rows rows={[
                  ["Live APY", `${pctPpm(sl.apyPpm)} · ${meta.source}`],
                  ["Low-case APY", pctPpm(sl.floorApyPpm)],
                  ["Allocated", usdc(sl.basisE6)],
                  ["Value now", usdc(sl.valueE6)],
                  ["Yield earned", usdc(earned), earned > 0n ? "gain" : undefined],
                ]} />
              </div>
            );
          })}
        </div>
        <p className="dnote"><ShieldCheck weight="fill" /> On this test network each sleeve is a vault that accrues at its protocol&apos;s live mainnet rate, read by the keeper from the public Kamino and DefiLlama APIs. Accrual runs {d.timeScale.toLocaleString()}× faster here, so 1 minute ≈ 1 month.</p>
      </Card>
      <Card title="Deposit collateral" sub="It earns yield. No trade can touch it.">
        <AmountField label="Amount" value={s} onChange={set} max={bal} hint={`Wallet: ${usdc(bal)} test USDC`} />
        <Rows rows={(st?.sleeves ?? []).map((sl) => [`To ${sl.name}`, amt ? usdc((amt * BigInt(sl.weightPpm)) / 1_000_000n) : "–"] as [string, string])} />
        <TxButton label="Deposit" disabled={!amt || amt === 0n || amt > bal}
          onClick={async () => { if (owner && amt && (await run("Deposit", () => client.depositIxs(owner, amt)))) set(""); }} />
      </Card>
      <Card title="Your collateral">
        <Rows rows={[
          ["Deposited", usdc(d.basis)],
          ["Value now", usdc(d.credit?.principalValueE6 ?? 0n)],
          ["Yield available", usdc(d.credit?.eligibleYieldE6 ?? 0n), "gain"],
          ["Yield used to pay back margin", usdc(d.credit?.yieldSweptE6 ?? 0n)],
          ["Blended APY", pctPpm(d.apyPpm)],
        ]} />
        <div className="dsplit">
          <ul className="dchecks">
            <Check ok={d.debt === 0n}>Nothing owed{d.debt > 0n && ` (${usdc(d.debt)} left)`}</Check>
            <Check ok={d.positions.length === 0 && (perp?.openOrders ?? 0) === 0}>No positions or orders</Check>
            <Check ok={(perp?.collateralE6 ?? 0n) === 0n}>Trading account settled</Check>
          </ul>
          <div className="dwd">
            <span>You receive</span>
            <b className="num">{usdc(d.credit?.principalValueE6 ?? 0n)}</b>
            <TxButton label="Withdraw everything" disabled={!canWithdraw} reason={d.basis === 0n ? "Nothing deposited." : !canWithdraw ? "Clear the checks first." : null}
              onClick={() => owner && run("Withdraw", () => client.withdrawIxs(owner))} />
          </div>
        </div>
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- Margin */
export function CreditPanel() {
  const d = useDerived();
  const { client, owner, run } = useApp();
  const [s, set, amt] = useAmount();

  if (d.basis === 0n) return <Empty title="Deposit collateral first" action={<a className="btn btn-ink" href="#vault">Go to Collateral</a>}>Your margin is sized from the yield your collateral will earn.</Empty>;

  const dr = d.drawable;
  const win = amt ? d.windowFor(amt) : null;
  const owe = amt ? (amt * (1_000_000n + d.premiumPpm)) / 1_000_000n : 0n;
  const after = d.debt + owe;
  const tNow = monthsToRepay(after, d.basis, d.apyPpm), tFloor = monthsToRepay(after, d.basis, d.floorPpm);
  const over = !!amt && amt > 0n && (amt > dr.max || win == null);
  return (
    <div className="dgrid">
      <Card title="Margin offer" sub={`Sized at the strategy's low-case ${pctPpm(d.floorPpm)} on ${usdc(d.basis, 0)} of collateral`}>
        <div className="dbig"><span>Take any amount up to</span><b className="num">{usdc(dr.max)}</b></div>
        <Rows rows={[
          ["Already owed", usdc(d.debt)],
          ["Flat fee", pctPpm(Number(d.premiumPpm), 0)],
          ["Liquidity available", usdc(d.lpCash)],
        ]} />
        <p className="dnote">Ask for more and your collateral takes longer to unlock if the trade is lost. What you owe is fixed when you draw and never grows.</p>
      </Card>
      <Card title="Get margin" sub="Type the amount you need. See when your collateral unlocks if all of it is lost.">
        <AmountField label="Margin" value={s} onChange={set} max={dr.max} />
        <Rows rows={[
          ["Owed if all of it is lost", over ? `Over your max of ${usdc(dr.max)}` : usdc(after), "loss"],
          ["If you win", "Profit pays it back at once"],
          ["If you lose, collateral unlocks in", tNow == null ? "never at 0%" : `${tNow.toFixed(1)} months`],
          ["At the low-case yield", tFloor == null ? "never at 0%" : `${tFloor.toFixed(1)} months`],
          ["On the demo clock", tNow ? `≈ ${realTime(tNow, d.timeScale)}` : "–"],
        ]} />
        <TxButton label="Get margin" disabled={!amt || amt === 0n || over || win == null} reason={dr.max === 0n ? "No room left on this collateral." : over ? "Above your max margin." : null}
          onClick={async () => { if (owner && amt && win && (await run("Get margin", () => client.drawCreditIxs(owner, amt, win)))) set(""); }} />
        <p className="dnote">Margin lands in your cross-margin trading account. It only leaves when you settle, which pays back what you owe first.</p>
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- Payback */
export function RecoveryPanel() {
  const d = useDerived();
  const { user, client, owner, run } = useApp();
  const [s, set, amt] = useAmount();
  const bal = user?.usdcBalance ?? 0n;
  const maxRepay = bal < d.debt ? bal : d.debt;
  const total = d.repaid + d.debt;
  const share = total > 0n ? Number(d.repaid) / Number(total) : 0;
  const eligible = d.credit?.eligibleYieldE6 ?? 0n;
  const c = d.credit;
  if (!c || (c.totalDrawnE6 === 0n && d.debt === 0n)) return <Empty title="Nothing to pay back">Get margin and trade first. If a trade loses, the loss shows up here and your collateral&apos;s yield pays it down.</Empty>;
  return (
    <div className="dgrid">
      <Card title="Left to pay back" sub="Margin first, then the flat fee." className="span2 drecover">
        <div className="dbig xl"><b className={`num ${d.debt > 0n ? "loss" : "gain"}`}>{usdc(d.debt)}</b><span>{d.debt > 0n ? `unlocks in ${months(d.monthsLeft)}` : "Paid off. Your collateral is unlocked."}</span></div>
        <div className="dprog"><motion.i initial={{ width: 0 }} animate={{ width: `${share * 100}%` }} transition={{ duration: 0.9, ease: EASE }} /></div>
        <div className="dprog-l num"><span>{usdc(d.repaid)} repaid</span><span>{(share * 100).toFixed(1)}%</span></div>
        <Ledger filled={d.debt > 0n ? d.monthsLeft ?? 36 : 0} />
      </Card>
      <Card title="Breakdown">
        <Rows rows={[
          ["Margin owed", usdc(c.principalOutstandingE6)],
          ["Fee owed", usdc(c.premiumOutstandingE6)],
          ["Paid by yield", usdc(c.yieldSweptE6), "gain"],
          ["Paid by trading or wallet", usdc(c.repaidE6 > c.yieldSweptE6 ? c.repaidE6 - c.yieldSweptE6 : 0n)],
          ["At today's blended yield, " + pctPpm(d.apyPpm), months(d.monthsLeft)],
          ["At the low-case yield, " + pctPpm(d.floorPpm), months(d.monthsLeftFloor)],
          ["Demo clock", d.monthsLeft ? `≈ ${realTime(d.monthsLeft, d.timeScale)}` : "–"],
        ]} />
      </Card>
      <Card title="Speed it up">
        <div className="dbig"><span>Yield ready to apply</span><b className="num gain">{usdc(eligible)}</b></div>
        <TxButton label="Apply yield now" disabled={eligible === 0n || d.debt === 0n} reason={d.debt === 0n ? "Nothing owed." : eligible === 0n ? "No new yield yet. The keeper also applies it every minute." : null}
          onClick={() => owner && run("Apply yield", () => client.sweepIxs(owner, owner))} />
        <AmountField label="Pay back from wallet" value={s} onChange={set} max={maxRepay} />
        <TxButton label="Pay back" tone="white" disabled={!amt || amt === 0n || amt > maxRepay}
          onClick={async () => { if (owner && amt && (await run("Pay back", () => client.repayIxs(owner, amt)))) set(""); }} />
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- Liquidity */
export function LiquidityPanel() {
  const { user, client, owner, run, protocol } = useApp();
  const [s, set, amt] = useAmount();
  const [w, setW, shares] = useAmount();
  const lq = protocol?.liquidity;
  const acct = lq?.account ?? null;
  const lpBal = user?.lpBalance ?? 0n;
  const price = lq?.sharePriceE6 ?? 1_000_000n;
  const value = (lpBal * price) / 1_000_000n;
  const bal = user?.usdcBalance ?? 0n;
  const nav = lq?.navE6 ?? 0n;
  const mm = acct && acct.equityE6 > 0n ? acct.equityE6 : 0n;
  const parts = [
    ["Cash", lq?.lpCashE6 ?? 0n],
    ["Margin advanced to traders", lq?.creditOutstandingE6 ?? 0n],
    ["Market-making account", mm],
  ] as const;
  const pool = protocol?.pool;
  return (
    <div className="dgrid">
      <div className="dkpis">
        <Kpi label="Vault value" value={usdc(nav, 0)} note={`${(Number(lq?.lpSupply ?? 0n) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })} shares`} />
        <Kpi label="Share price" value={usdc(price, 4)} tone={price >= 1_000_000n ? "gain" : "loss"} note="started at $1.0000" />
        <Kpi label="Trading fees to the vault" value={usdc(lq?.feesToLpE6 ?? 0n)} tone="gain" note="80% of every taker and maker fee" />
        <Kpi label="Insurance fund" value={usdc(lq?.insuranceFundE6 ?? 0n)} note={`covers bad debt first · ${usdc(lq?.badDebtE6 ?? 0n)} absorbed`} />
      </div>
      <Card title="What the vault does" sub="It quotes every order book, takes over liquidations the book cannot absorb, and advances margin against collateral yield." className="span2">
        <div className="alloc">
          {parts.map(([k, v], i) => (
            <motion.i key={k} style={{ background: CHROMA[i + 1] }} initial={{ width: 0 }} animate={{ width: `${nav > 0n ? (Number(v) / Number(nav)) * 100 : 0}%` }} transition={{ duration: 0.9, ease: EASE }}>
              <span>{nav > 0n ? ((Number(v) / Number(nav)) * 100).toFixed(0) : 0}%</span>
            </motion.i>
          ))}
        </div>
        <div className="alloc-l">
          {parts.map(([k, v], i) => <span key={k}><i style={{ background: CHROMA[i + 1] }} />{k} <b className="num">{usdc(v, 0)}</b></span>)}
        </div>
        <div className="ptable lq" role="table">
          <div role="row" className="pth"><span>Market-making inventory</span><span>Size</span><span>Entry</span><span>Mark</span><span>Value</span><span>P&amp;L</span></div>
          {(acct?.positions.length ?? 0) === 0 && <p className="pempty">Flat. The keeper is quoting both sides of every book.</p>}
          {acct?.positions.map((p) => (
            <div role="row" key={p.market}>
              <span className="pt-m"><span className="mi"><MarketIcon index={p.market} size={14} /></span><b>{p.symbol}</b><i className={`dtag ${p.side}`}>{p.side}</i></span>
              <span className="num" data-l="Size">{sz(p.sizeE6, p.market)} {MARKETS[p.market].base}</span>
              <span className="num" data-l="Entry">{px(p.entryPriceE6, p.market)}</span>
              <span className="num" data-l="Mark">{px(p.markPriceE6, p.market)}</span>
              <span className="num" data-l="Value">{usdc(p.notionalE6)}</span>
              <span className={`num ${p.upnlE6 >= 0n ? "gain" : "loss"}`} data-l="P&L">{signedUsdc(p.upnlE6)}</span>
            </div>
          ))}
        </div>
        <Rows rows={[
          ["Market-making equity", usdc(acct?.equityE6 ?? 0n)],
          ["Market-making volume", usdc(acct?.volumeE6 ?? 0n, 0)],
          ["Margin fees earned (80% of the flat 5%)", usdc(pool?.totalPremiumCollectedLp ?? 0n)],
        ]} />
      </Card>
      <Card title="Deposit" sub="Shares are priced at vault value, including open market-making P&L.">
        <AmountField label="Deposit" value={s} onChange={set} max={bal} />
        <TxButton label="Deposit to vault" disabled={!amt || amt === 0n || amt > bal}
          onClick={async () => { if (owner && amt && (await run("Deposit to vault", () => client.lpDepositIxs(owner, amt)))) set(""); }} />
        <p className="dnote">Risk: the vault takes the other side of trades and of liquidations. Trader collateral is never taken to pay it.</p>
      </Card>
      <Card title="Your position" sub={`1 share = ${usdc(price, 4)}`}>
        <div className="dbig"><span>Value</span><b className="num">{usdc(value)}</b></div>
        <AmountField label="Withdraw shares" value={w} onChange={setW} max={lpBal} suffix="LP" hint="Limited to the vault's cash." />
        <TxButton label="Withdraw from vault" tone="white" disabled={!shares || shares === 0n || shares > lpBal}
          onClick={async () => { if (owner && shares && (await run("Withdraw from vault", () => client.lpWithdrawIxs(owner, shares)))) setW(""); }} />
      </Card>
    </div>
  );
}

/* ---------------------------------------------------------------- Faucet */
export function FaucetPanel() {
  const { user, client, owner, run, sol, protocol } = useApp();
  const cap = protocol?.config.faucetCap ?? 25_000_000_000n;
  const opts = [1_000n, 5_000n, 20_000n].map((x) => x * 1_000_000n).filter((x) => x <= cap);
  const [pick, setPick] = useState(opts[opts.length - 1] ?? 1_000_000_000n);
  return (
    <div className="dgrid">
      <Card title="Test USDC" sub="A test mint controlled by the Serein program. Worthless by design.">
        <div className="dbig"><span>In your wallet</span><b className="num">{usdc(user?.usdcBalance ?? 0n)}</b></div>
        <Seg label="Amount" value={pick} onChange={setPick} options={opts.map((v) => ({ v, label: usdc(v, 0) }))} />
        <TxButton label="Mint test USDC" onClick={() => owner && run("Mint test USDC", () => client.faucetIxs(owner, pick))} />
      </Card>
      <Card title="SOL for fees" sub="Pays transaction fees. Not provided by Serein.">
        <div className="dbig"><span>Balance</span><b className="num">{sol == null ? "–" : `${sol.toFixed(3)} SOL`}</b></div>
        {owner && (
          <div className="daddr">
            <span>Send devnet SOL to</span>
            <code data-testid="wallet-address">{owner.toBase58()}</code>
            <button type="button" className="btn btn-white" onClick={() => navigator.clipboard?.writeText(owner.toBase58())}>Copy address</button>
          </div>
        )}
        <a className="btn btn-white" href="https://faucet.solana.com" target="_blank" rel="noopener noreferrer">Get devnet SOL <ArrowSquareOut /></a>
        <p className="dnote">0.05 SOL covers hundreds of orders.</p>
      </Card>
    </div>
  );
}
