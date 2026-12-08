// Accounting invariants over every Serein account, read-only.
//
//   npx tsx protocol/scripts/invariants.ts --state protocol/target/litesvm-state.json
//   SOLANA_RPC=<url> npx tsx protocol/scripts/invariants.ts [--tolerance <units>]
//
// With --state it reads the dump that the Rust simulation suite writes (format documented in
// programs/serein/tests/simulation.rs) and also requires every total to equal the one the Rust
// check computed. Without it, it reads the cluster at SOLANA_RPC (default devnet).
// Exits 1 when an invariant fails. The checks mirror `check` in the Rust simulation:
//   - per market: positions sum to zero and long OI = short OI = the sum of long positions
//   - books: sorted best first (price, then time), sizes > 0, depth within BOOK_DEPTH, known owners
//   - per account: open bids, open asks and open order count equal its resting orders
//   - clearing vault = Σ collateral − Σ entry quote + Σ funding paid + Σ fees accrued + insurance,
//     exact for --state; on a live cluster backstop flips at an off-tick mark leave dust, so the
//     difference must be within --tolerance (default 0 for --state, 1000 base units live)
//   - solvency: when no account has negative equity, the vault covers Σ equity + fees + insurance
//   - the LP liquidity account has nonnegative equity (LP NAV counts it floored at zero)
import { readFileSync } from "node:fs";
import { clusterApiUrl, Connection, PublicKey, type AccountInfo } from "@solana/web3.js";
import { MARKETS, PROGRAM_ID, SereinClient, pda, type BookView, type PerpAccountView } from "@serein/protocol";
import idl from "../sdk/src/idl/serein.json";

type Dump = {
  accounts: Record<string, { owner: string; lamports: number; data: string }>;
  expected: Record<string, string>;
};

/** Serves the reads SereinClient makes from a dump instead of a cluster. */
function dumpConnection(d: Dump): Connection {
  const infos = new Map<string, AccountInfo<Buffer>>(
    Object.entries(d.accounts).map(([k, a]) => [
      k,
      { owner: new PublicKey(a.owner), lamports: a.lamports, data: Buffer.from(a.data, "base64"), executable: false, rentEpoch: 0 },
    ]),
  );
  const get = (k: PublicKey) => infos.get(k.toBase58()) ?? null;
  const disc = Buffer.from(idl.accounts.find((a) => a.name === "PerpAccount")!.discriminator);
  const stub = {
    getAccountInfo: async (k: PublicKey) => get(k),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get),
    getSlot: async () => 0,
    getBlockTime: async () => null,
    getProgramAccounts: async () =>
      [...infos.entries()]
        .filter(([, a]) => a.owner.equals(PROGRAM_ID) && a.data.subarray(0, 8).equals(disc))
        .map(([k, account]) => ({ pubkey: new PublicKey(k), account })),
  };
  return stub as unknown as Connection;
}

function arg(name: string) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const statePath = arg("--state");
  const dump = statePath ? (JSON.parse(readFileSync(statePath, "utf8")) as Dump) : null;
  const tolerance = BigInt(arg("--tolerance") ?? (dump ? "0" : "1000"));
  const connection = dump
    ? dumpConnection(dump)
    : new Connection(process.env.SOLANA_RPC ?? clusterApiUrl("devnet"), "confirmed");
  const client = new SereinClient(connection);
  const protocol = await client.fetchProtocol();
  const books: BookView[] = await client.fetchBooks();
  const accounts: PerpAccountView[] = await client.fetchAllPerpAccounts(protocol, books);

  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    if (!ok) failures.push(what);
  };
  const known = new Set(accounts.map((a) => a.address.toBase58()));
  const totals: Record<string, bigint> = {};
  const bookDepth = Number(idl.constants.find((c) => c.name === "BOOK_DEPTH")!.value);

  let entries = 0n;
  for (const m of protocol.markets) {
    let base = 0n,
      longs = 0n;
    for (const a of accounts) {
      const p = a.raw[m.index];
      base += p.base;
      if (p.base > 0n) longs += p.base;
      entries += p.entryQuote;
    }
    check(base === 0n, `${m.symbol}: positions sum to ${base}, not 0`);
    check(m.longOiE6 === longs, `${m.symbol}: long OI ${m.longOiE6} ≠ sum of longs ${longs}`);
    check(m.longOiE6 === m.shortOiE6, `${m.symbol}: long OI ${m.longOiE6} ≠ short OI ${m.shortOiE6}`);
    totals[`market${m.index}_long_oi`] = longs;

    const book = books[m.index];
    for (const side of ["buy", "sell"] as const) {
      const orders = book.orders.filter((o) => o.side === side);
      check(orders.length <= bookDepth, `${m.symbol} ${side}: ${orders.length} orders exceed depth ${bookDepth}`);
      orders.forEach((o, j) => {
        check(o.sizeE6 > 0n, `${m.symbol} ${side} #${j}: zero size`);
        check(known.has(o.owner.toBase58()), `${m.symbol} ${side} #${j}: unknown owner ${o.owner.toBase58()}`);
        const prev = orders[j - 1];
        if (prev) {
          const sorted =
            prev.priceE6 === o.priceE6
              ? prev.ts <= o.ts && prev.id < o.id
              : side === "buy"
                ? prev.priceE6 > o.priceE6
                : prev.priceE6 < o.priceE6;
          check(sorted, `${m.symbol} ${side} #${j}: out of order`);
        }
      });
    }
  }

  let collateral = 0n,
    funding = 0n,
    positiveEquity = 0n,
    allNonnegative = true;
  for (const a of accounts) {
    const mine = books.flatMap((b) => b.orders.filter((o) => o.owner.equals(a.address)));
    check(mine.length === a.openOrders, `${a.address.toBase58()}: open orders ${a.openOrders} ≠ resting ${mine.length}`);
    for (const m of MARKETS) {
      const resting = (side: "buy" | "sell") =>
        mine.filter((o) => o.market === m.index && o.side === side).reduce((t, o) => t + o.sizeE6, 0n);
      const p = a.raw[m.index];
      check(p.openBids === resting("buy"), `${a.address.toBase58()} ${m.symbol}: open bids ${p.openBids} ≠ resting ${resting("buy")}`);
      check(p.openAsks === resting("sell"), `${a.address.toBase58()} ${m.symbol}: open asks ${p.openAsks} ≠ resting ${resting("sell")}`);
    }
    collateral += a.collateralE6;
    funding += a.fundingPaidE6;
    if (a.equityE6 > 0n) positiveEquity += a.equityE6;
    if (a.equityE6 < 0n) allNonnegative = false;
  }

  const fees = protocol.markets.reduce((t, m) => t + m.feesAccruedE6, 0n);
  const insurance = protocol.pool.insuranceFund;
  const vault = protocol.vaults.clearing;
  const claims = collateral - entries + funding + fees + insurance;
  const drift = vault - claims;
  check(drift >= -tolerance && drift <= tolerance, `clearing vault ${vault} − claims ${claims} = ${drift}, beyond ±${tolerance}`);
  check(!allNonnegative || vault >= positiveEquity + fees + insurance, `vault ${vault} < equity + fees + insurance ${positiveEquity + fees + insurance}`);
  const lp = accounts.find((a) => a.address.equals(pda.liquidity()));
  check(!lp || lp.equityE6 >= 0n, `liquidity account equity ${lp?.equityE6} is negative; LP NAV floors it at zero`);

  Object.assign(totals, {
    clearing_vault: vault,
    collateral,
    entry_quote: entries,
    funding_paid: funding,
    fees_accrued: fees,
    insurance_fund: insurance,
    positive_equity: positiveEquity,
  });
  if (dump) {
    for (const [name, want] of Object.entries(dump.expected)) {
      if (name === "flip_dust") continue;
      check(totals[name] === BigInt(want), `${name}: ${totals[name]} here, ${want} in the Rust check`);
    }
  }

  console.log(
    JSON.stringify(
      { source: statePath ?? "cluster", accounts: accounts.length, drift: drift.toString(), totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v.toString()])), failures },
      null,
      2,
    ),
  );
  if (failures.length) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
