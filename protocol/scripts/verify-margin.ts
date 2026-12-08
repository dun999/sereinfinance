// Devnet check of flexible margin: any amount, shortest payback window, windows only grow.
// A throwaway trader is funded with 0.05 SOL from the deployer, then repays and withdraws.
import { Wallet } from "@anchor-lang/core";
import { Connection, Keypair, SystemProgram, Transaction, type TransactionInstruction, clusterApiUrl } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { SereinClient, confirmSignature, horizonFor, type ProtocolState } from "@serein/protocol";

const ONE = 1_000_000n;
const fmt = (e6: bigint) => (Number(e6) / 1e6).toFixed(2);
const connection = new Connection(process.env.SOLANA_RPC ?? clusterApiUrl("devnet"), "confirmed");
const deployer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(`${homedir()}/.config/solana/serein-devnet.json`, "utf8"))));
const trader = Keypair.generate();
const me = trader.publicKey;
const client = new SereinClient(connection, new Wallet(trader));

async function send(name: string, ixs: TransactionInstruction[], signers = [trader]) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash();
  const tx = new Transaction({ feePayer: signers[0].publicKey, blockhash, lastValidBlockHeight }).add(...ixs);
  tx.sign(...signers);
  const sig = await connection.sendRawTransaction(tx.serialize());
  const r = await confirmSignature(connection, sig, lastValidBlockHeight);
  if (r.err) throw new Error(`${name}: ${JSON.stringify(r.err)}`);
  console.log("✓", name);
}
async function fails(name: string, ixs: TransactionInstruction[]) {
  try { await send(name, ixs); } catch { console.log("✓", name, "rejected as expected"); return; }
  throw new Error(`${name} should have failed`);
}

async function main() {
  await send("fund trader 0.05 SOL", [SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: me, lamports: 50_000_000 })], [deployer]);
  await send("faucet 21,000 test USDC", await client.faucetIxs(me, 21_000n * ONE));
  await send("deposit 20,000 collateral", await client.depositIxs(me, 20_000n * ONE));
  const p: ProtocolState = await client.fetchProtocol();
  const qp = { floorApyPpm: p.strategy.blendedFloorPpm, haircutPpm: p.config.haircutPpm, lpHurdlePpm: p.config.lpHurdlePpm, premiumPpm: p.config.premiumPpm };
  let u = await client.fetchUser(me, p);
  const basis = u.credit!.principalBasisE6;
  const w1 = horizonFor(basis, 0n, 250n * ONE, qp)!;
  console.log(`  $250 on $${fmt(basis)} → ${w1}-month window`);
  await send(`draw $250 over ${w1} months`, await client.drawCreditIxs(me, 250n * ONE, w1));
  u = await client.fetchUser(me, p);
  console.log(`  on-chain window ${u.credit!.horizonMonths}, owed $${fmt(u.credit!.debtE6)}`);
  if (u.credit!.horizonMonths !== w1) throw new Error("window not stored");
  await fails(`draw $10 over ${w1 - 1} months`, await client.drawCreditIxs(me, 10n * ONE, w1 - 1));
  const w2 = horizonFor(basis, u.credit!.debtE6, 500n * ONE, qp, w1)!;
  await send(`draw $500 more over ${w2} months`, await client.drawCreditIxs(me, 500n * ONE, w2));
  u = await client.fetchUser(me, p);
  console.log(`  on-chain window ${u.credit!.horizonMonths}, owed $${fmt(u.credit!.debtE6)}`);
  await send("settle (margin back to the debt)", await client.settleIxs(me));
  u = await client.fetchUser(me, p);
  if (u.credit!.debtE6 > 0n) await send(`repay $${fmt(u.credit!.debtE6)} from wallet`, await client.repayIxs(me, u.credit!.debtE6));
  await send("withdraw collateral", await client.withdrawIxs(me));
  console.log("done", me.toBase58());
}
main().catch((e) => { console.error(e); process.exit(1); });
