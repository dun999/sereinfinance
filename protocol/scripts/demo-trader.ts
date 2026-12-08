// Localnet only: a demo trader with collateral, margin from yield, open positions, a resting order and
// TP/SL, for reviewing the web app (open /app?watch=<printed address>). The key is kept in DEMO_KEY.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Wallet } from "@anchor-lang/core";
import { Connection, Keypair, LAMPORTS_PER_SOL, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { E6, SereinClient } from "@serein/protocol";

const rpc = process.env.SOLANA_RPC ?? "http://127.0.0.1:8899";
if (!rpc.includes("127.0.0.1") && !rpc.includes("localhost")) throw new Error("localnet only");
const keyPath = process.env.DEMO_KEY ?? "demo-trader.json";
const ONE = 1_000_000n;

async function main() {
  const trader = existsSync(keyPath) ? Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyPath, "utf8")))) : Keypair.generate();
  if (!existsSync(keyPath)) writeFileSync(keyPath, JSON.stringify([...trader.secretKey]), { mode: 0o600 });
  const me = trader.publicKey;
  const connection = new Connection(rpc, "confirmed");
  if ((await connection.getBalance(me)) < LAMPORTS_PER_SOL)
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
    console.log("✓", name);
  };
  let p = await client.fetchProtocol();
  let u = await client.fetchUser(me, p);
  if (!u.credit) {
    await send("faucet", await client.faucetIxs(me, 25_000n * ONE));
    await send("deposit collateral", await client.depositIxs(me, 20_000n * ONE));
    p = await client.fetchProtocol();
    u = await client.fetchUser(me, p);
    await send("draw margin", await client.drawCreditIxs(me, client.creditAvailable(u.credit, p, 24).available, 24));
    await send("own USDC to trading", await client.perpDepositIxs(me, 1_000n * ONE));
  }
  const books = await client.fetchBooks();
  const [sol, btc, eth] = p.markets;
  const lot = (usd: bigint, m: typeof sol) => ((usd * ONE * E6) / m.markPriceE6 / m.lotE6) * m.lotE6;
  await send("long SOL 5x with TP/SL", [
    ...(await client.setLeverageIxs(me, 0, 5)),
  ]);
  await send("buy SOL", await client.placeOrderWithTpSlIxs(me, { market: 0, side: "buy", type: "market", sizeE6: lot(1_500n, sol) }, { market: sol, book: books[0] },
    { tpE6: (sol.markPriceE6 * 112n) / 100n, slE6: (sol.markPriceE6 * 93n) / 100n }));
  await send("short ETH", await client.placeOrderIxs(me, { market: 2, side: "sell", type: "market", sizeE6: lot(900n, eth) }, { market: eth, book: books[2] }));
  await send("BTC bid", await client.placeOrderIxs(me, { market: 1, side: "buy", type: "limit", tif: "gtc", priceE6: (btc.markPriceE6 * 98n) / 100n, sizeE6: lot(600n, btc) }, { market: btc, book: books[1] }));
  console.log("demo trader", me.toBase58());
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
