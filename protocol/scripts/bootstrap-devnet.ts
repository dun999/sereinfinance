// Idempotent setup: config, vaults, the three markets, the LP liquidity account, LP cash, sleeve
// reserves and live APYs. Safe to rerun; it only fills what is missing.
import { BN } from "@anchor-lang/core";
import { MARKETS, pda } from "@serein/protocol";
import { sleeveApysPpm } from "./feeds";
import { runtime } from "./runtime";

const ONE = 1_000_000n;
const bn = (n: bigint | number) => new BN(n.toString());
const LP_TARGET = 100_000n * ONE;
const MARKET_MAKING = 40_000n * ONE;
const RESERVES = [10_000n * ONE, 4_000n * ONE, 6_000n * ONE];
// Localnet clones static Pyth accounts, so it accepts old prices there.
const MAX_ORACLE_AGE = Number(process.env.MAX_ORACLE_AGE ?? 120);
const TIME_SCALE = Number(process.env.TIME_SCALE ?? 43_830);

async function main() {
  const { client, owner, send, connection } = runtime();
  const ix = client.ix.bind(client);
  const me = { signer: owner };
  const exists = async (k: ReturnType<typeof pda.config>) => !!(await connection.getAccountInfo(k));

  const params = { keeper: owner, timeScale: TIME_SCALE, faucetCap: bn(25_000n * ONE), maxOracleAgeSecs: MAX_ORACLE_AGE, paused: false };
  if (!(await exists(pda.config()))) await send("initialize", [await ix("initialize", [params], me)]);
  if (!(await exists(pda.clearingVault()))) await send("init_vaults", [await ix("initVaults", [], me)]);
  for (const m of MARKETS) {
    if (await exists(pda.market(m.index))) continue;
    const args = {
      symbol: m.symbol,
      feedId: [...Buffer.from(m.feedId, "hex")],
      pyth: m.pythAccount,
      tick: bn(m.tickE6),
      lot: bn(m.lotE6),
      maxLeverage: m.maxLeverage,
      impactNotional: bn(1_000n * ONE),
      maxOiNotional: bn(2_000_000n * ONE),
    };
    await send("create " + m.symbol, [await ix("createMarket", [m.index, args], { signer: owner, market: m.index })]);
  }
  if (!(await exists(pda.liquidity()))) await send("init_liquidity", [await ix("initLiquidity", [], me)]);

  const protocol = await client.fetchProtocol();
  const c = protocol.config;
  if (c.timeScale !== TIME_SCALE || c.maxOracleAgeSecs !== MAX_ORACLE_AGE)
    await send("set_params", [await ix("setParams", [{ ...params, keeper: c.keeper, paused: c.paused }], me)]);
  const apys = await sleeveApysPpm();
  const current = protocol.strategy.sleeves.map((s) => s.apyPpm);
  const next = apys.map((a, i) => a ?? current[i]) as [number, number, number];
  if (next.some((a, i) => a !== current[i])) await send("sleeve APYs " + next.join("/"), [await client.setSleeveApysIx(owner, next)]);
  await send("refresh markets", [await client.refreshIx(owner)]);

  // Lifetime contributions: a rerun after trading must not refill consumed cash.
  const cap = c.faucetCap;
  for (;;) {
    const missing = LP_TARGET - (await client.fetchProtocol()).pool.totalLpDeposited;
    if (missing <= 0n) break;
    const amount = missing < cap ? missing : cap;
    await send("LP deposit", [...(await client.faucetIxs(owner, amount)), ...(await client.lpDepositIxs(owner, amount))]);
  }
  const allocated = (await client.fetchProtocol()).pool.liquidityAllocated;
  if (allocated < MARKET_MAKING)
    await send("allocate to market making", [await client.allocateLiquidityIx(owner, MARKET_MAKING - allocated, true)]);
  const funded = (await client.fetchProtocol()).pool.reserveFunded;
  const total = RESERVES.reduce((a, b) => a + b, 0n);
  if (funded < total)
    for (const [i, amount] of RESERVES.entries())
      await send("reserve sleeve " + i, [
        ...(await client.faucetIxs(owner, amount)),
        await client.fundYieldReserveIx(owner, i, amount),
      ]);
  const p = await client.fetchProtocol();
  console.log("markets", p.markets.map((m) => `${m.symbol} oracle ${Number(m.oraclePriceE6) / 1e6}`).join(", "));
  console.log("LP NAV", Number(p.liquidity.navE6) / 1e6, "liquidity account", Number(p.liquidity.account?.equityE6 ?? 0n) / 1e6);
  console.log("sleeves", p.strategy.sleeves.map((s) => `${s.name} ${s.apyPpm / 1e4}%`).join(", "));
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
