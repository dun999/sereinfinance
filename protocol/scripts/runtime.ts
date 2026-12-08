import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Wallet } from "@anchor-lang/core";
import {
  clusterApiUrl,
  Connection,
  Keypair,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { SereinClient, confirmSignature } from "@serein/protocol";

export function runtime() {
  const signer = Keypair.fromSecretKey(
    Uint8Array.from(
      JSON.parse(readFileSync(join(homedir(), ".config/solana/serein-devnet.json"), "utf8")),
    ),
  );
  const owner = signer.publicKey;
  if (owner.toBase58() !== "BnZa5yCXCt6dnK7RgMwyJAghdQXwP7bbyaHXWsmzs8S4")
    throw new Error("Unexpected devnet signer");
  // SOLANA_RPC lets the same scripts target a local validator or a private devnet RPC.
  const connection = new Connection(process.env.SOLANA_RPC ?? clusterApiUrl("devnet"), "confirmed");
  const client = new SereinClient(connection, new Wallet(signer));
  async function send(name: string, ixs: TransactionInstruction[], quiet = false) {
    const tx = new Transaction().add(...ixs);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = owner;
    tx.sign(signer);
    const signature = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    const result = await confirmSignature(connection, signature, lastValidBlockHeight);
    if (result.err) throw new Error(name + " failed: " + JSON.stringify(result.err));
    if (!quiet) console.log(new Date().toISOString().slice(11, 19), name, signature.slice(0, 16));
    return signature;
  }
  return { owner, signer, connection, client, send };
}

export async function attempt(label: string, task: () => Promise<unknown>) {
  try {
    await task();
  } catch (error) {
    const e = error as { message?: string; logs?: string[] };
    const log = e.logs?.find((l) => l.includes("Error Message")) ?? "";
    console.error(new Date().toISOString().slice(11, 19), label, (e.message ?? String(error)).slice(0, 300), log);
  }
}
