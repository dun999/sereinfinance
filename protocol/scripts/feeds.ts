import { clusterApiUrl, Connection } from "@solana/web3.js";
import { MARKETS, PYTH_RECEIVER, PYTH_RECEIVER_PRO } from "@serein/protocol";

// Free, keyless sources only.
// Prices: Pyth's standard sponsored price accounts (push oracle, shard 0), owned by the Pyth Solana
// Receiver and kept fresh by Pyth on devnet and mainnet. The program reads them directly; the keeper
// reads the same accounts to centre its quotes.
// Yields: Kamino's public API for Kamino USDC, DefiLlama's public yields API for Ethena sUSDe and
// Jupiter Lend USDC. These are mainnet rates; on devnet each sleeve accrues at the reported rate.

export type Observation = { priceE6: bigint; confE6: bigint; publishedAt: number };
const pythRpc = new Connection(process.env.PYTH_RPC ?? process.env.SOLANA_RPC ?? clusterApiUrl("devnet"), "confirmed");

async function json<T>(url: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(new URL(url).hostname + " returned HTTP " + response.status);
  return response.json() as Promise<T>;
}

function toE6(mantissa: bigint, expo: number) {
  const shift = expo + 6;
  return shift >= 0 ? mantissa * 10n ** BigInt(shift) : mantissa / 10n ** BigInt(-shift);
}

/** The Pyth price for every market, read from the same accounts the program verifies. */
export async function pythPrices(): Promise<(Observation | null)[]> {
  const infos = await pythRpc.getMultipleAccountsInfo(MARKETS.map((m) => m.pythAccount));
  return infos.map((info, i) => {
    if (!info || !(info.owner.equals(PYTH_RECEIVER) || info.owner.equals(PYTH_RECEIVER_PRO))) return null;
    const d = info.data;
    // PriceUpdateV2: discriminator, write authority, verification level, PriceFeedMessage.
    if (d[40] !== 1) return null; // full Wormhole verification only
    if (d.subarray(41, 73).toString("hex") !== MARKETS[i].feedId) return null;
    const expo = d.readInt32LE(89);
    return {
      priceE6: toE6(d.readBigInt64LE(73), expo),
      confE6: toE6(d.readBigUInt64LE(81), expo),
      publishedAt: Number(d.readBigInt64LE(93)),
    };
  });
}

function ppm(rate: number, label: string) {
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) throw new Error(label + " APY outside range");
  return Math.round(rate * 1_000_000);
}

async function kaminoUsdc() {
  const market = "7u3HeHxYDLhnCoErrtycNokbQYbWGzLs6JSDqGAv5PfF";
  const reserve = "D6q6wuQSrifJKZYpR1M8R4YawnLDtDsMmWM1NbBmgJ59";
  const rows = await json<{ reserve: string; supplyApy: string | number }[]>(
    "https://api.kamino.finance/kamino-market/" + market + "/reserves/metrics",
  );
  const raw = rows.find((r) => r.reserve === reserve)?.supplyApy;
  if (raw == null || String(raw).trim() === "") throw new Error("Missing Kamino USDC supply APY");
  return ppm(Number(raw), "Kamino");
}

async function llama(pool: string, label: string) {
  const { data } = await json<{ data: { timestamp: string; apy: number }[] }>("https://yields.llama.fi/chart/" + pool);
  const last = data.at(-1);
  if (!last) throw new Error("No DefiLlama data for " + label);
  if (Date.now() - Date.parse(last.timestamp) > 3 * 86_400_000) throw new Error(label + " APY is stale");
  return ppm(last.apy / 100, label);
}

export const APY_SOURCES = [
  { sleeve: "Kamino USDC", source: "api.kamino.finance (reserve D6q6wuQS…)" },
  { sleeve: "Ethena sUSDe", source: "DefiLlama pool 66985a81-9c51-46ca-9977-42b4fe7bc6df" },
  { sleeve: "Jupiter Lend USDC", source: "DefiLlama pool d783c8df-e2ed-44b4-8317-161ccc1b5f06" },
];

/** Live APYs in sleeve order (Kamino, Ethena, Jupiter Lend). A failed source returns null. */
export async function sleeveApysPpm(): Promise<(number | null)[]> {
  const results = await Promise.allSettled([
    kaminoUsdc(),
    llama("66985a81-9c51-46ca-9977-42b4fe7bc6df", "Ethena sUSDe"),
    llama("d783c8df-e2ed-44b4-8317-161ccc1b5f06", "Jupiter Lend USDC"),
  ]);
  return results.map((r, i) => {
    if (r.status === "fulfilled") return r.value;
    console.error(APY_SOURCES[i].sleeve, r.reason instanceof Error ? r.reason.message : r.reason);
    return null;
  });
}
