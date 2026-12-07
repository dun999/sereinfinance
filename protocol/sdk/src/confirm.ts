import type { Connection, TransactionError } from "@solana/web3.js";

/**
 * Confirm a transaction by polling `getSignatureStatuses` over HTTP. Unlike `connection.confirmTransaction`
 * this never opens a websocket: on public RPCs a rejected websocket reconnects in a loop and burns the
 * per-IP connection limit for every other request.
 */
export async function confirmSignature(
  connection: Connection,
  signature: string,
  lastValidBlockHeight: number,
  { intervalMs = 1500, timeoutMs = 90_000 } = {},
): Promise<{ err: TransactionError | null }> {
  const started = Date.now();
  for (let i = 0; ; i++) {
    const status = await connection.getSignatureStatuses([signature]).then((r) => r.value[0]).catch(() => undefined);
    if (status?.err) return { err: status.err };
    if (status && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) return { err: null };
    if (i % 4 === 3) {
      const height = await connection.getBlockHeight("confirmed").catch(() => 0);
      if (height > lastValidBlockHeight) throw new Error(`Transaction ${signature} expired before confirmation`);
    }
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out confirming ${signature}`);
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
