"use client";

import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import {
  MARKETS,
  liquidationPrice,
  orderCost,
  roundToLot,
  roundToTick,
  simulateMarketFill,
  type BookLevel,
  type BookView,
  type MarketView,
  type OrderInput,
  type OrderView,
  type RawPosition,
} from "@serein/protocol";
import { fromUnits, parseAmount, signedUsdc, usdc } from "@/lib/fmt";
import { explorer } from "@/lib/app-config";
import { ArrowSquareOut, CaretDown, SolanaLogo, TokenIcon } from "../icons";
import { useApp, useNow } from "./state";
import { fundingApr, fundingPct, px, sz, useDerived } from "./derive";
import { Rows, TxButton } from "./ui";
import { useTheme } from "@/lib/theme";
import PriceChart, { change24h, type Candle, type ChartLine } from "./PriceChart";

const E6 = 1_000_000n;
const n6 = (e6: bigint) => Number(e6) / 1e6;
const pct = (x: number, d = 2) => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`;
const abs = (x: bigint) => (x < 0n ? -x : x);
const hms = (secs: number) => {
  const s = Math.max(0, secs);
  return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const time = (ts: number) => new Date(ts * 1000).toLocaleTimeString("en-US", { hour12: false });

export const MarketIcon = ({ index, size = 20 }: { index: number; size?: number }) =>
  index === 0 ? <SolanaLogo size={size} /> : <TokenIcon symbol={MARKETS[index].base} size={size} />;

/* ------------------------------------------------------------------ market bar */
function MarketPicker({ mi, setMi }: { mi: number; setMi: (i: number) => void }) {
  const d = useDerived();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const spec = MARKETS[mi];
  return (
    <div className="mpick" ref={ref}>
      <button type="button" className="mpick-btn" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <MarketIcon index={mi} size={22} />
        <b>{spec.symbol}</b>
        <em>{spec.maxLeverage}×</em>
        <CaretDown className="caret" />
      </button>
      {open && (
        <div className="mpick-menu" role="listbox" aria-label="Markets">
          <div className="mpick-h"><span>Market</span><span>Mark price</span><span>Funding (1h)</span><span>Volume</span><span>Open interest</span></div>
          {MARKETS.map((s) => {
            const v = d.market(s.index);
            return (
              <button key={s.symbol} type="button" role="option" aria-selected={s.index === mi} onClick={() => { setMi(s.index); setOpen(false); }}>
                <span className="mpick-m"><MarketIcon index={s.index} size={18} /><b>{s.symbol}</b><em>{s.maxLeverage}×</em></span>
                <span className="num">{v?.markPriceE6 ? px(v.markPriceE6, s.index) : "–"}</span>
                <span className={`num ${v && v.predictedFundingRatePpb < 0n ? "loss" : "gain"}`}>{v ? fundingPct(v.predictedFundingRatePpb) : "–"}</span>
                <span className="num">{v ? usdc(v.volumeE6, 0) : "–"}</span>
                <span className="num">{v ? usdc(v.openInterestNotionalE6, 0) : "–"}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MarketBar({ mi, setMi, candles }: { mi: number; setMi: (i: number) => void; candles: Candle[] }) {
  const d = useDerived();
  const now = useNow();
  const m = d.market(mi);
  const ch = change24h(candles);
  const age = m ? now - m.oracleTs : 0;
  return (
    <div className="mbar">
      <MarketPicker mi={mi} setMi={setMi} />
      {m && (
        <dl className="mbar-stats">
          <div title="Fair price used for P&L, margin and liquidations: median of Pyth, the book and the funding basis"><dt>Mark</dt><dd className="num">{px(m.markPriceE6, mi)}</dd></div>
          <div title="Pyth price feed and how long ago it updated">
            <dt>Oracle</dt>
            <dd className="num"><i className={`dot ${d.fresh(m, now) ? "on" : "off"}`} />{px(m.oraclePriceE6, mi)} <small>{now ? `${Math.max(0, age)}s` : ""}</small></dd>
          </div>
          <div><dt>24h change</dt><dd className={`num ${ch == null ? "" : ch >= 0 ? "gain" : "loss"}`}>{ch == null ? "–" : pct(ch)}</dd></div>
          <div><dt>Volume</dt><dd className="num">{usdc(m.volumeE6, 0)}</dd></div>
          <div><dt>Open interest</dt><dd className="num">{usdc(m.openInterestNotionalE6, 0)}</dd></div>
          <div title="Predicted hourly funding rate and time to the next payment">
            <dt>Funding / countdown</dt>
            <dd className="num"><span className={m.predictedFundingRatePpb >= 0n ? "gain" : "loss"}>{fundingPct(m.predictedFundingRatePpb)}</span><span>{now ? hms(m.nextFundingTs - now) : ""}</span></dd>
          </div>
        </dl>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ order book */
function group(levels: BookLevel[], g: bigint, bids: boolean) {
  const out: BookLevel[] = [];
  for (const l of levels) {
    const p = bids ? (l.priceE6 / g) * g : ((l.priceE6 + g - 1n) / g) * g;
    const last = out[out.length - 1];
    if (last && last.priceE6 === p) { last.sizeE6 += l.sizeE6; last.orders += l.orders; }
    else out.push({ priceE6: p, sizeE6: l.sizeE6, orders: l.orders });
  }
  return out;
}

function Book({ mi, book, mine, onPrice }: { mi: number; book?: BookView; mine: Set<string>; onPrice: (p: bigint) => void }) {
  const [tab, setTab] = useState<"book" | "trades">("book");
  const [gi, setGi] = useState(0);
  const [usd, setUsd] = useState(false);
  const tick = MARKETS[mi].tickE6;
  const groups = [tick, tick * 10n, tick * 100n];
  useEffect(() => setGi(0), [mi]);
  const DEPTH = 24;
  const asks = book ? group(book.asks, groups[gi], false).slice(0, DEPTH) : [];
  const bids = book ? group(book.bids, groups[gi], true).slice(0, DEPTH) : [];
  const cum = (ls: BookLevel[]) => { let t = 0n; return ls.map((l) => (t += usd ? (l.sizeE6 * l.priceE6) / E6 : l.sizeE6)); };
  const ca = cum(asks), cb = cum(bids);
  const maxCum = Number([...ca, ...cb].reduce((a, b) => (b > a ? b : a), 1n));
  const bestBid = book?.bids[0]?.priceE6, bestAsk = book?.asks[0]?.priceE6;
  const spread = bestBid && bestAsk ? bestAsk - bestBid : null;
  const myPrices = (side: "buy" | "sell") => new Set((book?.orders ?? []).filter((o) => o.side === side && mine.has(o.owner.toBase58())).map((o) => {
    const g = groups[gi];
    return String(side === "buy" ? (o.priceE6 / g) * g : ((o.priceE6 + g - 1n) / g) * g);
  }));
  const myBids = myPrices("buy"), myAsks = myPrices("sell");
  const qty = (l: BookLevel) => (usd ? usdc((l.sizeE6 * l.priceE6) / E6, 0).slice(1) : sz(l.sizeE6, mi));
  const total = (v: bigint) => (usd ? Number(n6(v)).toLocaleString("en-US", { maximumFractionDigits: 0 }) : sz(v, mi));
  const row = (l: BookLevel, c: bigint, side: "bid" | "ask", my: boolean) => (
    <button type="button" key={side + l.priceE6} className={`ob-row ${side}`} onClick={() => onPrice(l.priceE6)} title="Use this price">
      <i style={{ width: `${(Number(c) / maxCum) * 100}%` }} />
      <span className="num p">{px(l.priceE6, mi)}{my && <em className="ob-mine" aria-label="your order" />}</span>
      <span className="num">{qty(l)}</span>
      <span className="num">{total(c)}</span>
    </button>
  );
  return (
    <section className="ob" aria-label="Order book">
      <header className="ob-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "book"} onClick={() => setTab("book")}>Order book</button>
        <button type="button" role="tab" aria-selected={tab === "trades"} onClick={() => setTab("trades")}>Trades</button>
      </header>
      {tab === "book" ? (
        <div className="ob-body">
          <div className="ob-ctl">
            <select aria-label="Price grouping" value={gi} onChange={(e) => setGi(Number(e.target.value))}>
              {groups.map((g, i) => <option key={i} value={i}>{n6(g)}</option>)}
            </select>
            <button type="button" className="ob-unit" onClick={() => setUsd((v) => !v)} title="Show sizes in USD or the asset">{usd ? "USD" : MARKETS[mi].base}</button>
          </div>
          <div className="ob-h num"><span>Price</span><span>Size ({usd ? "USD" : MARKETS[mi].base})</span><span>Total</span></div>
          <div className="ob-asks">
            {asks.length === 0 && <p className="ob-empty">No asks</p>}
            {asks.map((l, i) => ({ l, c: ca[i] })).reverse().map(({ l, c }) => row(l, c, "ask", myAsks.has(String(l.priceE6))))}
          </div>
          <div className="ob-mid num">
            <span>Spread</span>
            <b>{spread != null ? px(spread, mi) : "–"}</b>
            <span>{spread != null && bestBid ? `${((Number(spread) / Number(bestBid)) * 100).toFixed(3)}%` : ""}</span>
          </div>
          <div className="ob-bids">
            {bids.length === 0 && <p className="ob-empty">No bids</p>}
            {bids.map((l, i) => row(l, cb[i], "bid", myBids.has(String(l.priceE6))))}
          </div>
        </div>
      ) : (
        <div className="ob-body">
          <div className="ob-h num"><span>Price</span><span>Size ({MARKETS[mi].base})</span><span>Time</span></div>
          <div className="ob-trades">
            {(book?.fills ?? []).length === 0 && <p className="ob-empty">No trades yet</p>}
            {(book?.fills ?? []).map((f, i) => (
              <div key={i} className={`ob-row ${f.takerSide === "buy" ? "bid" : "ask"}`}>
                <span className="num p">{px(f.priceE6, mi)}</span>
                <span className="num">{sz(f.sizeE6, mi)}</span>
                <span className="num">{time(f.ts)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <footer className="ob-foot" title="This is Serein's own on-chain order book. The same margin can also trade on Phoenix Perpetuals through a Serein-owned account, so funds can only come back to Serein. The route is built and tested against Phoenix's real programs. Phoenix Perps runs only on mainnet, so devnet uses this book.">
        On-chain book <span aria-hidden="true">·</span> <b>Phoenix</b> route at mainnet
      </footer>
    </section>
  );
}

/* ------------------------------------------------------------------ order ticket */
function Ticket({ mi, book, m, pick }: { mi: number; book?: BookView; m?: MarketView; pick: { price: bigint; n: number } | null }) {
  const d = useDerived();
  const now = useNow();
  const { client, owner, run, protocol } = useApp();
  const spec = MARKETS[mi];
  const [type, setType] = useState<"market" | "limit">("market");
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const [tif, setTif] = useState<"gtc" | "ioc" | "alo">("gtc");
  const [priceS, setPriceS] = useState("");
  const [sizeS, setSizeS] = useState("");
  const [unit, setUnit] = useState<"base" | "usd">("usd");
  const [reduce, setReduce] = useState(false);
  const [tpsl, setTpsl] = useState(false);
  const [tpS, setTpS] = useState("");
  const [slS, setSlS] = useState("");
  const [slip, setSlip] = useState(100);
  const [levOpen, setLevOpen] = useState(false);
  const perp = d.perp;
  const lev = perp?.leverage[mi] ?? spec.maxLeverage;
  const [levDraft, setLevDraft] = useState(lev);
  useEffect(() => { setLevDraft(lev); }, [lev, mi]);
  useEffect(() => { setPriceS(""); setSizeS(""); setTpS(""); setSlS(""); }, [mi]);
  useEffect(() => {
    if (!pick) return;
    setType("limit");
    setPriceS(fromUnits(pick.price));
  }, [pick]);

  const buy = side === "buy";
  const bestOpp = buy ? book?.asks[0]?.priceE6 : book?.bids[0]?.priceE6;
  const mid = book?.bids[0] && book?.asks[0] ? (book.bids[0].priceE6 + book.asks[0].priceE6) / 2n : m?.markPriceE6 ?? 0n;
  const limitPx = parseAmount(priceS);
  const ref = type === "limit" ? limitPx ?? 0n : bestOpp ?? m?.markPriceE6 ?? 0n;
  const typed = parseAmount(sizeS);
  const sizeE6 = !typed || ref === 0n ? 0n : roundToLot(unit === "base" ? typed : (typed * E6) / ref, spec.lotE6);
  const notional = (sizeE6 * ref) / E6;
  const position = perp?.raw[mi].base ?? 0n;
  const closing = (buy && position < 0n) || (!buy && position > 0n) ? abs(position) : 0n;
  const free = perp?.freeMarginE6 ?? 0n;
  const maxSize = ref > 0n ? roundToLot((free * BigInt(lev) * E6) / ref + closing, spec.lotE6) : 0n;
  const takerFee = protocol?.config.takerFeePpm ?? 450, makerFee = protocol?.config.makerFeePpm ?? 150;
  const fee = (notional * BigInt(type === "market" ? takerFee : makerFee)) / 1_000_000n;
  // A resting limit order also reserves its maker fee and any distance past the mark, as the program does.
  const reserve = type === "limit" && m && sizeE6 > 0n && ref > 0n ? orderCost(buy, sizeE6, ref, m.markPriceE6, makerFee) : 0n;
  const marginReq = notional / BigInt(lev) + reserve;
  const minOrder = protocol?.config.minOrderNotionalE6 ?? 10n * E6;
  const levels = buy ? book?.asks ?? [] : book?.bids ?? [];
  const sim = type === "market" && sizeE6 > 0n ? simulateMarketFill(levels, sizeE6, undefined, buy) : null;
  const fillPx = sim && sim.filledE6 > 0n ? sim.avgPriceE6 : ref;
  const slippage = sim && mid > 0n && sim.filledE6 > 0n ? Math.abs(Number(sim.avgPriceE6 - mid)) / Number(mid) : 0;

  // Liquidation price if the order fills.
  const liq = useMemo(() => {
    if (!perp || !protocol || sizeE6 === 0n || fillPx === 0n) return null;
    const raw: RawPosition[] = perp.raw.map((r) => ({ ...r }));
    const dir = buy ? 1n : -1n;
    const r = raw[mi];
    const nb = r.base + dir * sizeE6;
    if (r.base === 0n || (r.base > 0n) === buy) r.entryQuote += (dir * sizeE6 * fillPx) / E6;
    else if (nb === 0n || (nb > 0n) === (r.base > 0n)) r.entryQuote = (r.entryQuote * abs(nb)) / abs(r.base);
    else r.entryQuote = (nb * fillPx) / E6;
    r.base = nb;
    return liquidationPrice(perp.collateralE6 - fee, raw, protocol.risk, mi);
  }, [perp, protocol, sizeE6, fillPx, buy, mi, fee]);

  const tpPx = parseAmount(tpS), slPx = parseAmount(slS);
  const tpBad = tpsl && tpPx != null && fillPx > 0n && (buy ? tpPx <= fillPx : tpPx >= fillPx);
  const slBad = tpsl && slPx != null && fillPx > 0n && (buy ? slPx >= fillPx : slPx <= fillPx);
  const roe = (p: bigint | null) => (p && fillPx ? ((Number(p) - Number(fillPx)) / Number(fillPx)) * (buy ? 1 : -1) * lev : null);
  const fresh = d.fresh(m, now);
  const reason = !perp
    ? "Deposit USDC in Portfolio, or get margin, to start trading."
    : !fresh ? "Waiting for a fresh Pyth price."
    : type === "limit" && !limitPx ? "Enter a price."
    : sizeE6 === 0n ? "Enter a size."
    : !reduce && notional < minOrder ? `Minimum order is ${usdc(minOrder)}.`
    : reduce && closing === 0n ? "Nothing to reduce on this side."
    : !reduce && closing === 0n && marginReq > free ? "Not enough free margin."
    : tpBad ? "Take profit must be beyond the entry." : slBad ? "Stop loss must be on the losing side of the entry."
    : null;
  const label = `${buy ? "Buy" : "Sell"} ${spec.base}`;
  const submit = async () => {
    if (!owner || !m || !book) return;
    const input: OrderInput = {
      market: mi, side, type, tif, sizeE6, reduceOnly: reduce, slippageBps: slip,
      priceE6: type === "limit" && limitPx ? roundToTick(limitPx, spec.tickE6) : undefined,
    };
    const ok = await run(label, () =>
      tpsl && (tpPx || slPx)
        ? client.placeOrderWithTpSlIxs(owner, input, { market: m, book }, { tpE6: tpPx ?? undefined, slE6: slPx ?? undefined })
        : client.placeOrderIxs(owner, input, { market: m, book }),
    );
    if (ok) { setSizeS(""); setTpS(""); setSlS(""); }
  };
  const setPct = (p: number) => {
    const s = (maxSize * BigInt(p)) / 100n;
    const v = unit === "base" ? roundToLot(s, spec.lotE6) : (s * ref) / E6;
    setSizeS(v > 0n ? fromUnits(unit === "base" ? v : (v / 10_000n) * 10_000n) : "");
  };
  const pctNow = maxSize > 0n ? Math.min(100, Number((sizeE6 * 100n) / maxSize)) : 0;

  return (
    <section className="tk" aria-label="Order ticket">
      <div className="tk-top">
        <span className="tk-mode">Cross</span>
        <button type="button" className="tk-lev-btn" onClick={() => setLevOpen((v) => !v)} aria-expanded={levOpen} disabled={!perp}>
          {lev}×
        </button>
      </div>
      {levOpen && perp && (
        <div className="tk-levpop">
          <div className="tk-levpop-h"><span>Leverage for {spec.symbol}</span><b className="num">{levDraft}×</b></div>
          <input type="range" min={1} max={spec.maxLeverage} value={levDraft} onChange={(e) => setLevDraft(Number(e.target.value))} aria-label="Leverage" />
          <div className="tk-levpop-s num"><span>1×</span><span>Max {spec.maxLeverage}×</span></div>
          <TxButton label={`Set ${levDraft}× leverage`} full disabled={levDraft === lev}
            onClick={async () => { if (owner && (await run(`Set ${levDraft}× leverage`, () => client.setLeverageIxs(owner, mi, levDraft)))) setLevOpen(false); }} />
        </div>
      )}
      <div className="tk-type" role="tablist" aria-label="Order type">
        {(["market", "limit"] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={type === t} onClick={() => setType(t)}>{t === "market" ? "Market" : "Limit"}</button>
        ))}
      </div>
      <div className="tk-side" role="radiogroup" aria-label="Side">
        <button type="button" role="radio" aria-checked={buy} className="long" onClick={() => setSide("buy")}>Buy / Long</button>
        <button type="button" role="radio" aria-checked={!buy} className="short" onClick={() => setSide("sell")}>Sell / Short</button>
      </div>
      <div className="tk-info">
        <div><span>Available to trade</span><b className="num">{usdc(free)}</b></div>
        <div><span>Current position</span><b className={`num ${position > 0n ? "gain" : position < 0n ? "loss" : ""}`}>{sz(position, mi)} {spec.base}</b></div>
      </div>
      {type === "limit" && (
        <label className="tk-in">
          <span>Price</span>
          <input inputMode="decimal" placeholder="0.00" value={priceS} onChange={(e) => setPriceS(e.target.value.replace(/[^\d.]/g, ""))} />
          <button type="button" onClick={() => mid > 0n && setPriceS(fromUnits(roundToTick(mid, spec.tickE6)))}>Mid</button>
        </label>
      )}
      <label className="tk-in">
        <span>Size</span>
        <input inputMode="decimal" placeholder="0" value={sizeS} onChange={(e) => setSizeS(e.target.value.replace(/[^\d.]/g, ""))} />
        <button type="button" onClick={() => { setUnit((u) => (u === "usd" ? "base" : "usd")); setSizeS(""); }} title="Switch size unit">{unit === "usd" ? "USD" : spec.base}</button>
      </label>
      <div className="tk-slider">
        <div className="tk-range" style={{ "--p": `${pctNow}%` } as CSSProperties}>
          {[0, 25, 50, 75, 100].map((v) => <i key={v} style={{ left: `${v}%` }} className={pctNow >= v ? "on" : ""} />)}
          <input type="range" min={0} max={100} value={pctNow} onChange={(e) => setPct(Number(e.target.value))} aria-label="Size as a share of the maximum" />
        </div>
        <label className="tk-pct">
          <input inputMode="numeric" value={pctNow} onChange={(e) => setPct(Math.min(100, Number(e.target.value.replace(/\D/g, "")) || 0))} aria-label="Size in percent of the maximum" />
          <span>%</span>
        </label>
      </div>
      <div className="tk-opts">
        <div>
          <label><input type="checkbox" checked={reduce} onChange={(e) => setReduce(e.target.checked)} />Reduce only</label>
          <label><input type="checkbox" checked={tpsl} onChange={(e) => setTpsl(e.target.checked)} disabled={reduce} />Take profit / stop loss</label>
        </div>
        {type === "limit" && (
          <select aria-label="Time in force" value={tif} onChange={(e) => setTif(e.target.value as "gtc" | "ioc" | "alo")}>
            <option value="gtc">GTC</option><option value="ioc">IOC</option><option value="alo">ALO</option>
          </select>
        )}
      </div>
      {tpsl && !reduce && (
        <div className="tk-tpsl">
          <label className={`tk-in sm${tpBad ? " bad" : ""}`}>
            <span>TP price</span>
            <input inputMode="decimal" placeholder="Take profit" value={tpS} onChange={(e) => setTpS(e.target.value.replace(/[^\d.]/g, ""))} />
            <em className="num gain">{roe(tpPx) != null ? pct(roe(tpPx)!, 1) : ""}</em>
          </label>
          <label className={`tk-in sm${slBad ? " bad" : ""}`}>
            <span>SL price</span>
            <input inputMode="decimal" placeholder="Stop loss" value={slS} onChange={(e) => setSlS(e.target.value.replace(/[^\d.]/g, ""))} />
            <em className="num loss">{roe(slPx) != null ? pct(roe(slPx)!, 1) : ""}</em>
          </label>
        </div>
      )}
      <TxButton label={label} tone={buy ? "long" : "short"} full inline disabled={!!reason} reason={reason} onClick={submit} />
      <Rows rows={[
        ["Liquidation price", liq ? px(liq, mi) : sizeE6 > 0n ? "None" : "–", liq ? "loss" : undefined],
        ["Order value", notional ? usdc(notional) : "–"],
        ["Margin required", notional ? usdc(marginReq) : "–"],
        ...(type === "market" ? [
          ["Est. fill price", sim && sim.filledE6 > 0n ? `${px(sim.avgPriceE6, mi)}${sim.complete ? "" : " (partial)"}` : "–"],
          ["Slippage", (
            <span className="tk-slip">
              Est {(slippage * 100).toFixed(3)}% / Max{" "}
              <select aria-label="Max slippage" value={slip} onChange={(e) => setSlip(Number(e.target.value))}>
                {[25, 50, 100, 200, 500].map((b) => <option key={b} value={b}>{b / 100}%</option>)}
              </select>
            </span>
          )],
        ] as [string, ReactNode][] : []),
        ["Fees", `${(takerFee / 1e4).toFixed(4)}% / ${(makerFee / 1e4).toFixed(4)}%`],
      ]} />
    </section>
  );
}

/* ------------------------------------------------------------------ account box */
// Summary only: deposits, withdrawals and settling live in Portfolio, as on other exchanges.
function AccountBox() {
  const d = useDerived();
  const perp = d.perp;
  const ratio = perp ? Math.min(1, perp.marginRatio) : 0;
  return (
    <section className="tk tk-acct" aria-label="Trading account">
      <header><b>Account</b><span>Cross margin</span></header>
      <Rows rows={[
        ["Equity", perp ? usdc(perp.equityE6) : "–"],
        ["Unrealized P&L", perp ? signedUsdc(d.openPnl) : "–", d.openPnl > 0n ? "gain" : d.openPnl < 0n ? "loss" : undefined],
        ["Maintenance margin", perp ? usdc(perp.mmRequiredE6) : "–"],
        ["Account leverage", perp ? `${d.accountLeverage.toFixed(2)}×` : "–"],
        ["Margin owed", usdc(d.debt), d.debt > 0n ? "loss" : undefined],
      ]} />
      <div className="tk-ratio">
        <div><span>Margin ratio</span><b className={`num ${ratio > 0.66 ? "loss" : ""}`}>{(ratio * 100).toFixed(1)}%</b></div>
        <i><em style={{ width: `${ratio * 100}%` }} className={ratio > 0.66 ? "hot" : ""} /></i>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ bottom tabs */
type BTab = "balances" | "positions" | "orders" | "tpsl" | "history" | "funding";

/** Balances, positions, orders and history tabs: under the trade terminal and on Portfolio. */
export function ActivityTabs({ setMi: pickMarket, initial = "positions" }: { setMi?: (i: number) => void; initial?: BTab }) {
  // Outside the terminal, picking a market opens the trade page.
  const setMi = pickMarket ?? (() => { window.location.hash = "market"; });
  const d = useDerived();
  const now = useNow();
  const { client, owner, run, books, fills, loadFills, protocol, user, sol } = useApp();
  const [tab, setTab] = useState<BTab>(initial);
  const me = d.perp?.address.toBase58();
  const orders: OrderView[] = (books ?? []).flatMap((b) => b.orders.filter((o) => o.owner.toBase58() === me));
  useEffect(() => {
    if (tab !== "history") return;
    loadFills();
    const t = window.setInterval(loadFills, 15_000);
    return () => window.clearInterval(t);
  }, [tab, loadFills]);
  const tabs: [BTab, string, number | null][] = [
    ["balances", "Balances", null],
    ["positions", "Positions", d.positions.length],
    ["orders", "Open orders", orders.length],
    ["tpsl", "TP / SL", d.perp?.triggers.length ?? 0],
    ["history", "Trade history", null],
    ["funding", "Funding", null],
  ];
  const closeAll = (i: number, size: bigint) => ({ market: i, side: size > 0n ? "sell" : "buy", type: "market", sizeE6: abs(size), reduceOnly: true, slippageBps: 200 } as OrderInput);
  return (
    <section className="ppanel" aria-label="Account activity">
      <header className="ptabs" role="tablist">
        {tabs.map(([k, l, n]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}{n ? <em className="num">{n}</em> : null}</button>
        ))}
        {tab === "positions" && d.positions.length > 0 && <span className={`ptabs-r num ${d.openPnl >= 0n ? "gain" : "loss"}`}>{signedUsdc(d.openPnl)} unrealized</span>}
      </header>
      <div className="pbody">
      {tab === "balances" && (() => {
        const wallet = user?.usdcBalance ?? 0n;
        const collateral = d.credit?.principalValueE6 ?? 0n;
        const lp = protocol && user ? (user.lpBalance * protocol.liquidity.sharePriceE6) / E6 : 0n;
        const rows: [string, string, string, string, string][] = [
          ["USDC", "Wallet", usdc(wallet), usdc(wallet), "Test tokens"],
          ["USDC", "Trading account", usdc(d.perp?.equityE6 ?? 0n), d.debt > 0n ? "$0.00" : usdc(d.perp?.withdrawableE6 ?? 0n), d.debt > 0n ? "Settle to withdraw" : "Cross margin"],
          ["Collateral", "Kamino · Ethena · Jupiter Lend", usdc(collateral), d.debt > 0n ? "$0.00" : usdc(collateral), d.debt > 0n ? "Locked until margin is repaid" : "Earning yield"],
          ["LP shares", "Liquidity vault", usdc(lp), usdc(lp), ""],
          ["SOL", "Wallet", sol == null ? "–" : `${sol.toFixed(4)} SOL`, "", "Network fees"],
        ];
        return (
          <div className="ptable bal" role="table">
            <div role="row" className="pth"><span>Asset</span><span>Held in</span><span>Total</span><span>Available</span><span>Status</span></div>
            {rows.map(([a, w, t, av, n]) => (
              <div role="row" key={a + w}>
                <span data-l="Asset"><b>{a}</b></span><span data-l="Held in">{w}</span>
                <span className="num" data-l="Total">{t}</span><span className="num" data-l="Available">{av}</span>
                <span className="muted" data-l="Status">{n}</span>
              </div>
            ))}
          </div>
        );
      })()}

      {tab === "positions" && (<>
        <div className="ptable pos" role="table">
          <div role="row" className="pth"><span>Market</span><span>Size</span><span>Value</span><span>Entry</span><span>Mark</span><span>P&amp;L (ROE)</span><span>Liq. price</span><span>Margin</span><span>Funding</span><span /></div>
          {d.positions.map((p) => {
            const m = d.market(p.market);
            return (
              <div role="row" key={p.market}>
                <button type="button" className="pt-m" onClick={() => setMi(p.market)}>
                  <span className="mi"><MarketIcon index={p.market} size={16} /></span>
                  <span><b>{p.symbol}</b><i className={`dtag ${p.side}`}>{p.side === "long" ? "Long" : "Short"} {p.leverage}×</i></span>
                </button>
                <span className={`num ${p.side === "long" ? "gain" : "loss"}`} data-l="Size">{sz(abs(p.sizeE6), p.market)} {MARKETS[p.market].base}</span>
                <span className="num" data-l="Value">{usdc(p.notionalE6)}</span>
                <span className="num" data-l="Entry">{px(p.entryPriceE6, p.market)}</span>
                <span className="num" data-l="Mark">{px(p.markPriceE6, p.market)}</span>
                <span className={`num ${p.upnlE6 >= 0n ? "gain" : "loss"}`} data-l="P&L">{signedUsdc(p.upnlE6)} <small>({pct(p.roePpm / 1e6, 1)})</small></span>
                <span className="num" data-l="Liq. price">{p.liqPrice ? px(p.liqPrice, p.market) : "–"}</span>
                <span className="num" data-l="Margin">{usdc(p.marginUsedE6)}</span>
                <span className={`num ${p.fundingOwedE6 > 0n ? "loss" : p.fundingOwedE6 < 0n ? "gain" : ""}`} data-l="Funding">{signedUsdc(-p.fundingOwedE6)}</span>
                <span>
                  <TxButton label={`Close ${p.symbol}`} tone="white" disabled={!d.fresh(m, now) || !books}
                    onClick={() => owner && m && books && run(`Close ${p.symbol}`, async () => {
                      const slots = (d.perp?.triggers ?? []).filter((t) => t.market === p.market).map((t) => t.slot);
                      const cancels = (await Promise.all(slots.map((slot) => client.cancelTriggerIxs(owner, slot)))).flat();
                      return [...(await client.placeOrderIxs(owner, closeAll(p.market, p.sizeE6), { market: m, book: books[p.market] })), ...cancels];
                    })} />
                </span>
              </div>
            );
          })}
        </div>
        {d.positions.length === 0 && <p className="pempty">No open positions yet</p>}
      </>)}

      {tab === "orders" && (<>
        <div className="ptable ord" role="table">
          <div role="row" className="pth"><span>Time</span><span>Market</span><span>Side</span><span>Price</span><span>Size</span><span>Value</span><span>Type</span><span /></div>
          {orders.map((o) => (
            <div role="row" key={String(o.id)}>
              <span className="num" data-l="Time">{time(o.ts)}</span>
              <button type="button" className="pt-m" onClick={() => setMi(o.market)}><span className="mi"><MarketIcon index={o.market} size={14} /></span><b>{MARKETS[o.market].symbol}</b></button>
              <span className={o.side === "buy" ? "gain" : "loss"} data-l="Side">{o.side === "buy" ? "Buy" : "Sell"}</span>
              <span className="num" data-l="Price">{px(o.priceE6, o.market)}</span>
              <span className="num" data-l="Size">{sz(o.sizeE6, o.market)}</span>
              <span className="num" data-l="Value">{usdc((o.sizeE6 * o.priceE6) / E6)}</span>
              <span data-l="Type">Limit{o.reduceOnly ? " · reduce only" : ""}</span>
              <span><TxButton label={`Cancel order ${o.id}`} tone="white" onClick={() => owner && run(`Cancel order ${o.id}`, () => client.cancelOrderIxs(owner, o.market, o.id))} /></span>
            </div>
          ))}
        </div>
        {orders.length === 0 && <p className="pempty">No open orders yet</p>}
      </>)}

      {tab === "tpsl" && (<>
        <div className="ptable trg" role="table">
          <div role="row" className="pth"><span>Market</span><span>Type</span><span>Trigger (mark)</span><span>Size</span><span>Execution</span><span>Mark now</span><span /></div>
          {(d.perp?.triggers ?? []).map((t) => (
            <div role="row" key={t.slot}>
              <button type="button" className="pt-m" onClick={() => setMi(t.market)}><span className="mi"><MarketIcon index={t.market} size={14} /></span><b>{t.symbol}</b></button>
              <span className={t.kind === "tp" ? "gain" : "loss"} data-l="Type">{t.kind === "tp" ? "Take profit" : "Stop loss"}{!d.positions.some((p) => p.market === t.market) && <small className="muted"> · no position</small>}</span>
              <span className="num" data-l="Trigger">{t.side === "sell" ? (t.kind === "tp" ? "≥ " : "≤ ") : t.kind === "tp" ? "≤ " : "≥ "}{px(t.triggerPriceE6, t.market)}</span>
              <span className="num" data-l="Size">{t.sizeE6 === 0n ? "Whole position" : sz(t.sizeE6, t.market)}</span>
              <span data-l="Execution">{t.limitPriceE6 ? `Limit ${px(t.limitPriceE6, t.market)}` : "Market"}</span>
              <span className="num" data-l="Mark">{px(d.market(t.market)?.markPriceE6 ?? 0n, t.market)}</span>
              <span><TxButton label={`Cancel ${t.kind.toUpperCase()} ${t.slot}`} tone="white" onClick={() => owner && run(`Cancel ${t.kind.toUpperCase()} ${t.slot}`, () => client.cancelTriggerIxs(owner, t.slot))} /></span>
            </div>
          ))}
        </div>
        {(d.perp?.triggers.length ?? 0) === 0 && <p className="pempty">No take-profit or stop-loss orders. Add them with the ticket&apos;s TP/SL option.</p>}
      </>)}

      {tab === "history" && (<>
        <div className="ptable his" role="table">
          <div role="row" className="pth"><span>Time</span><span>Market</span><span>Side</span><span>Price</span><span>Size</span><span>Value</span><span>Fee</span><span>Role</span></div>
          {(fills ?? []).map((f, i) => (
            <div role="row" key={f.signature + i}>
              <a className="num" data-l="Time" href={explorer("tx", f.signature)} target="_blank" rel="noopener noreferrer">{time(f.ts)} <ArrowSquareOut /></a>
              <span data-l="Market"><b>{MARKETS[f.market].symbol}</b></span>
              <span className={f.side === "buy" ? "gain" : "loss"} data-l="Side">{f.side === "buy" ? "Buy" : "Sell"}</span>
              <span className="num" data-l="Price">{px(f.priceE6, f.market)}</span>
              <span className="num" data-l="Size">{sz(f.sizeE6, f.market)}</span>
              <span className="num" data-l="Value">{usdc((f.sizeE6 * f.priceE6) / E6)}</span>
              <span className="num" data-l="Fee">{usdc(f.feeE6, 4)}</span>
              <span data-l="Role">{f.role === "maker" ? "Maker" : "Taker"}</span>
            </div>
          ))}
        </div>
        {(!d.perp || !fills?.length) && <p className="pempty">{!d.perp ? "No trades yet" : fills == null ? "Loading…" : "No trades yet"}</p>}
      </>)}

      {tab === "funding" && protocol && (
        <div className="ptable fnd" role="table">
          <div role="row" className="pth"><span>Market</span><span>Last hourly</span><span>Predicted</span><span>Annualized</span><span>Next in</span><span>Your position</span><span>Pending</span></div>
          {protocol.markets.map((m) => {
            const pos = d.positions.find((p) => p.market === m.index);
            return (
              <div role="row" key={m.index}>
                <button type="button" className="pt-m" onClick={() => setMi(m.index)}><span className="mi"><MarketIcon index={m.index} size={14} /></span><b>{m.symbol}</b></button>
                <span className={`num ${m.lastFundingRatePpb >= 0n ? "gain" : "loss"}`} data-l="Last hourly">{fundingPct(m.lastFundingRatePpb)}</span>
                <span className={`num ${m.predictedFundingRatePpb >= 0n ? "gain" : "loss"}`} data-l="Predicted">{fundingPct(m.predictedFundingRatePpb)}</span>
                <span className="num" data-l="Annualized">{(fundingApr(m.predictedFundingRatePpb) * 100).toFixed(2)}%</span>
                <span className="num" data-l="Next in">{now ? hms(m.nextFundingTs - now) : "–"}</span>
                <span className="num" data-l="Your position">{pos ? `${sz(pos.sizeE6, m.index)} ${m.base}` : "–"}</span>
                <span className={`num ${pos && pos.fundingOwedE6 > 0n ? "loss" : "gain"}`} data-l="Pending">{pos ? signedUsdc(-pos.fundingOwedE6) : "–"}</span>
              </div>
            );
          })}
          <p className="pnote">Positive rates mean longs pay shorts, every hour, on position value at the oracle price. The rate is the order book&apos;s premium over Pyth plus 0.01% per 8 hours of interest, capped at 0.5% per hour. Total funding paid by this account: {signedUsdc(-(d.perp?.fundingPaidE6 ?? 0n))}.</p>
        </div>
      )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ terminal */
export function MarketPanel() {
  const d = useDerived();
  const { books } = useApp();
  const theme = useTheme();
  const [mi, setMi] = useState(0);
  const [candles, setCandles] = useState<Candle[]>([]);
  const [pick, setPick] = useState<{ price: bigint; n: number } | null>(null);
  const m = d.market(mi);
  const book = books?.[mi];
  const pos = d.positions.find((p) => p.market === mi);
  const mine = new Set(d.perp ? [d.perp.address.toBase58()] : []);
  const lines: ChartLine[] = [];
  if (m?.markPriceE6) lines.push({ price: n6(m.markPriceE6), title: "Mark", color: "#8a5cf6" });
  if (pos) {
    lines.push({ price: n6(pos.entryPriceE6), title: "Entry", color: theme === "dark" ? "#d4d4d8" : "#111113", dashed: false });
    if (pos.liqPrice) lines.push({ price: pos.liqPrice, title: "Liq.", color: "#f2542d" });
  }
  for (const t of d.perp?.triggers.filter((x) => x.market === mi) ?? [])
    lines.push({ price: n6(t.triggerPriceE6), title: t.kind.toUpperCase(), color: t.kind === "tp" ? "#13a05a" : "#f2542d" });
  for (const o of book?.orders.filter((x) => mine.has(x.owner.toBase58())) ?? [])
    lines.push({ price: n6(o.priceE6), title: o.side === "buy" ? "Bid" : "Ask", color: "#3a6bff" });
  return (
    <div className="term">
      <div className="t-bar"><MarketBar mi={mi} setMi={setMi} candles={candles} /></div>
      <section className="term-chart t-chart" aria-label={`${MARKETS[mi].symbol} chart`}>
        <PriceChart symbol={MARKETS[mi].symbol} lines={lines} onCandles={setCandles} />
      </section>
      <div className="t-book"><Book mi={mi} book={book} mine={mine} onPrice={(price) => setPick({ price, n: Date.now() })} /></div>
      <div className="t-bottom"><ActivityTabs setMi={setMi} /></div>
      <aside className="t-side">
        <Ticket mi={mi} book={book} m={m} pick={pick} />
        <AccountBox />
      </aside>
    </div>
  );
}

