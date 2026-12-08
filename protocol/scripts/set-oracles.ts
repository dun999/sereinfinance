// Admin: point every market at the Pyth account listed in the SDK (MARKETS[i].pythAccount).
// The program verifies the account's owner, full verification and feed id before switching.
// Usage: SOLANA_RPC=<rpc> npx tsx scripts/set-oracles.ts
import { MARKETS } from "@serein/protocol";
import { runtime } from "./runtime";

(async () => {
  const { owner, client, send } = runtime();
  for (let i = 0; i < MARKETS.length; i++) {
    await send(`set ${MARKETS[i].symbol} oracle`, [await client.setMarketOracleIx(owner, i)]);
  }
  const p = await client.fetchProtocol();
  for (const m of p.markets) console.log(m.symbol, "oracle", (m as { pyth?: { toBase58(): string } }).pyth?.toBase58?.() ?? "(see market account)", "price", Number(m.oraclePriceE6) / 1e6);
})().catch((e) => { console.error(e); process.exit(1); });
