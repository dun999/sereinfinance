// End-to-end check against a running localnet (scripts/localnet.sh): a fresh trader deposits
// collateral, draws margin from future yield and trades through the SDK the way the web app does.
import { Wallet } from "@anchor-lang/core";
import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { E6, MARKETS, SereinClient, type ProtocolState } from "@serein/protocol";

const rpc = process.env.SOLANA_RPC ?? "http://127.0.0.1:8899";
if (!rpc.includes("127.0.0.1") && !rpc.includes("localhost")) throw new Error("smoke test runs on localnet only");
const ONE = 1_000_000n;
const fmt = (e6: bigint) => (Number(e6) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 4 });

async function main() {
  const connection = new Connection(rpc, "confirmed");
  const trader = Keypair.generate();
  const me = trader.publicKey;
  await connection.confirmTransaction(await connection.requestAirdrop(me, 5 * LAMPORTS_PER_SOL), "confirmed");
  const client = new SereinClient(connection, new Wallet(trader));
  const send = async (name: string, ixs: TransactionInstruction[]) => {
    const tx = new Transaction().add(...ixs);
    tx.feePayer = me;
    tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
    tx.sign(trader);
    const sig = await connection.sendRawTransaction(tx.serialize());
    const r = await connection.confirmTransaction(sig, "confirmed");
    if (r.value.err) throw new Error(name + " " + JSON.stringify(r.value.err));
    console.log("✓", name, `(${tx.serialize().length} bytes)`);
  };
  const state = async () => {
    const p: ProtocolState = await client.fetchProtocol();
    const books = await client.fetchBooks();
    return { p, u: await client.fetchUser(me, p, books), books };
  };

  await send("faucet 20,000", await client.faucetIxs(me, 20_000n * ONE));
  await send("deposit collateral 20,000", await client.depositIxs(me, 20_000n * ONE));
  let { p, u, books } = await state();
  const credit = client.creditAvailable(u.credit, p, 24);
  console.log("  collateral", fmt(u.credit!.principalValueE6), "margin available (24m)", fmt(credit.available));
  await send("draw margin", await client.drawCreditIxs(me, credit.available, 24));

  const sol = p.markets[0];
  console.log("  SOL book", books[0].bids[0] && fmt(books[0].bids[0].priceE6), "/", books[0].asks[0] && fmt(books[0].asks[0].priceE6), "mark", fmt(sol.markPriceE6));
  await send("set SOL leverage 5x", await client.setLeverageIxs(me, 0, 5));
  const size = ((300n * ONE * E6) / sol.markPriceE6 / sol.lotE6) * sol.lotE6; // ≈ $300
  await send("market buy " + fmt(size) + " SOL with TP/SL", await client.placeOrderWithTpSlIxs(
    me,
    { market: 0, side: "buy", type: "market", sizeE6: size },
    { market: sol, book: books[0] },
    { tpE6: (sol.markPriceE6 * 110n) / 100n, slE6: (sol.markPriceE6 * 90n) / 100n },
  ));
  ({ p, u, books } = await state());
  const pos = u.perp!.positions[0];
  console.log("  position", pos.side, fmt(pos.sizeE6), "entry", fmt(pos.entryPriceE6), "liq", pos.liqPrice?.toFixed(3), "triggers", u.perp!.triggers.length);

  const btc = p.markets[1];
  const limit = (btc.markPriceE6 * 97n) / 100n;
  const btcSize = ((200n * ONE * E6) / limit / btc.lotE6) * btc.lotE6;
  await send("BTC limit buy (GTC, rests)", await client.placeOrderIxs(me, { market: 1, side: "buy", type: "limit", tif: "gtc", priceE6: limit, sizeE6: btcSize }, { market: btc, book: books[1] }));
  ({ p, u, books } = await state());
  const mine = books[1].orders.find((o) => o.owner.equals(u.perp!.address))!;
  console.log("  resting", mine.side, fmt(mine.sizeE6), "@", fmt(mine.priceE6), "open orders", u.perp!.openOrders);

  // With the BTC order resting, margin checks elsewhere must be passed the BTC book.
  const eth = p.markets[2];
  const ethSize = ((150n * ONE * E6) / eth.markPriceE6 / eth.lotE6) * eth.lotE6;
  await send("ETH market sell (BTC order resting)", await client.placeOrderIxs(me, { market: 2, side: "sell", type: "market", sizeE6: ethSize }, { market: eth, book: books[2] }));
  await send("set ETH leverage 10x (BTC order resting)", await client.setLeverageIxs(me, 2, 10));
  ({ p, u, books } = await state());
  console.log("  margin with resting order: IM", fmt(u.perp!.imRequiredE6), "(without books", fmt((await client.fetchUser(me, p)).perp!.imRequiredE6) + ")");
  await send("cancel BTC order", await client.cancelOrderIxs(me, 1, mine.id));
  ({ p, u, books } = await state());
  console.log("  equity", fmt(u.perp!.equityE6), "IM", fmt(u.perp!.imRequiredE6), "MM", fmt(u.perp!.mmRequiredE6), "fees", fmt(u.perp!.feesPaidE6));

  for (const t of u.perp!.triggers) await send("cancel trigger " + t.kind, await client.cancelTriggerIxs(me, t.slot));
  for (const x of u.perp!.positions)
    await send("close " + x.symbol, await client.placeOrderIxs(
      me,
      { market: x.market, side: x.sizeE6 > 0n ? "sell" : "buy", type: "market", sizeE6: x.sizeE6 < 0n ? -x.sizeE6 : x.sizeE6, reduceOnly: true },
      { market: p.markets[x.market], book: books[x.market] },
    ));
  ({ p, u } = await state());
  console.log("  flat:", u.perp!.positions.length === 0, "realized", fmt(u.perp!.realizedPnlE6), "volume", fmt(u.perp!.volumeE6));
  await send("settle", await client.settleIxs(me));
  ({ p, u } = await state());
  console.log("  debt after settle", fmt(u.credit!.debtE6), "wallet", fmt(u.usdcBalance));
  const fills = await client.fetchAccountFills(u.perp!.address);
  console.log("  history", fills.map((f) => `${MARKETS[f.market].base} ${f.side} ${fmt(f.sizeE6)}@${fmt(f.priceE6)} ${f.role}`).join("; "));
  console.log("  LP NAV", fmt(p.liquidity.navE6), "share price", fmt(p.liquidity.sharePriceE6), "insurance", fmt(p.liquidity.insuranceFundE6));
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
