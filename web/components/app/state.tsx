"use client";

import { ConnectionProvider, WalletProvider, useAnchorWallet, useConnection, useWallet } from "@solana/wallet-adapter-react";
import { LAMPORTS_PER_SOL, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SereinClient, confirmSignature, pda, type AccountFill, type BookView, type ProtocolState, type SereinErrorName, type UserState } from "@serein/protocol";
import { RPC_URL, explorer } from "@/lib/app-config";
import { TestWalletAdapter } from "@/lib/test-wallet";

type Toast = { id: number; kind: "ok" | "err" | "pending"; title: string; body?: string; href?: string };

type Ctx = {
  client: SereinClient;
  protocol: ProtocolState | null;
  protocolError: string | null;
  books: BookView[] | null;
  user: UserState | null;
  fills: AccountFill[] | null;
  loadFills: () => void;
  owner: PublicKey | null;
  watching: boolean;
  sol: number | null;
  loading: boolean;
  busy: string | null;
  refresh: () => Promise<void>;
  run: (label: string, build: () => Promise<TransactionInstruction[]>) => Promise<boolean>;
  toasts: Toast[];
  dismiss: (id: number) => void;
};

const AppCtx = createContext<Ctx | null>(null);
export const useApp = () => {
  const c = useContext(AppCtx);
  if (!c) throw new Error("useApp outside provider");
  return c;
};

/** Seconds since epoch, ticking once a second. */
export function useNow() {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Math.floor(Date.now() / 1000));
    const t = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

/** One sentence per program error. Keyed by the generated error names, so a new or renamed error fails the build. */
const ERRORS: Record<SereinErrorName, string> = {
  Math: "The amounts are out of range. Try a smaller size.",
  Parameter: "The protocol rejected this setting.",
  Unauthorized: "This wallet is not allowed to do that.",
  Amount: "Enter an amount within the allowed range.",
  Paused: "New risk is paused. You can still close positions and withdraw.",
  Liquidity: "Not enough liquidity is available for that amount right now.",
  Policy: "That payback window is not available.",
  Budget: "That is more margin than your collateral can back.",
  Stale: "The oracle price is stale. Waiting for a fresh Pyth update.",
  Locked: "Close positions, cancel orders and settle first.",
  Healthy: "That account is above maintenance margin.",
  NothingToSweep: "There is no yield to apply yet.",
  Oracle: "The market's price feed is not valid.",
  Margin: "Not enough margin for this order, including your resting orders.",
  Tick: "Price or size is not a multiple of the market's tick or lot size.",
  MinNotional: "The order is below the minimum order value.",
  BookFull: "The order book is full at this side. Try a closer price.",
  WouldCross: "Post-only order would have traded immediately.",
  ReduceOnly: "Reduce-only order would not reduce your position.",
  OpenInterest: "Market open interest is at its cap.",
  NoOrder: "That order is no longer on the book.",
  NotTriggered: "The trigger price has not been reached.",
  TriggerImmediate: "That trigger price would fire right away.",
  TriggerFull: "All trigger slots are in use. Cancel one first.",
  Maker: "The book changed while you were signing. Try again.",
  TooManyOrders: "You have too many open orders. Cancel some first.",
  Invariant: "The protocol rejected an inconsistent state. Nothing changed.",
};
const isErrorName = (code: string): code is SereinErrorName => Object.hasOwn(ERRORS, code);
/** Pull a human sentence out of a failed transaction (Anchor error, wallet rejection, RPC error). */
function explain(e: unknown): string {
  const err = e as { message?: string; logs?: string[]; transactionLogs?: string[]; name?: string };
  const logs = err.logs ?? err.transactionLogs ?? [];
  for (const l of logs) {
    const code = l.match(/Error Code: (\w+)/)?.[1];
    if (code && isErrorName(code)) return ERRORS[code];
    const m = l.match(/Error Message: (.*?)\.?$/);
    if (m) return m[1];
  }
  const msg = err.message ?? String(e);
  if (/\b429\b|rate limit/i.test(msg)) return "The public RPC is rate-limiting right now. Try again in a few seconds.";
  if (/reject|declined|cancel/i.test(msg) || err.name === "WalletSignTransactionError") return "Cancelled in your wallet.";
  if (/insufficient lamports|insufficient funds for fee|Attempt to debit an account but found no record/i.test(msg)) return "Not enough SOL for fees. Get some from faucet.solana.com.";
  const anchor = msg.match(/Error Message: (.*?)\./);
  if (anchor) return anchor[1];
  return msg.length > 160 ? msg.slice(0, 157) + "…" : msg;
}

const isRateLimit = (e: unknown) => /\b429\b|rate limit/i.test((e as { message?: string })?.message ?? "");
/** Retry rate-limited RPC calls with backoff. Re-sending the same signed transaction is safe. */
async function withRetry<T>(fn: () => Promise<T>, tries = 6): Promise<T> {
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= tries - 1 || !isRateLimit(e)) throw e;
      await new Promise((r) => setTimeout(r, 700 * 2 ** i));
    }
  }
}

function useWatchParam() {
  const [watch, setWatch] = useState<PublicKey | null>(null);
  useEffect(() => {
    const w = new URLSearchParams(window.location.search).get("watch");
    if (!w) return;
    try { setWatch(new PublicKey(w)); } catch { /* ignore bad keys */ }
  }, []);
  return watch;
}
const visible = () => document.visibilityState === "visible";

function Inner({ children }: { children: ReactNode }) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction, signTransaction } = useWallet();
  const anchorWallet = useAnchorWallet();
  const watch = useWatchParam();
  const owner = publicKey ?? watch;
  const client = useMemo(() => new SereinClient(connection, anchorWallet ?? undefined), [connection, anchorWallet]);

  const [protocol, setProtocol] = useState<ProtocolState | null>(null);
  const [protocolError, setProtocolError] = useState<string | null>(null);
  const [books, setBooks] = useState<BookView[] | null>(null);
  const [user, setUser] = useState<UserState | null>(null);
  const [fills, setFills] = useState<AccountFill[] | null>(null);
  const [sol, setSol] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const tid = useRef(0);
  const protocolRef = useRef<ProtocolState | null>(null);
  const booksRef = useRef<BookView[] | null>(null);
  // Polling pauses while a transaction is in flight so the public RPC's rate limit goes to the transaction.
  const busyRef = useRef(false);

  const push = useCallback((t: Omit<Toast, "id">) => {
    const id = ++tid.current;
    setToasts((v) => [...v.slice(-3), { ...t, id }]);
    if (t.kind !== "pending") window.setTimeout(() => setToasts((v) => v.filter((x) => x.id !== id)), t.kind === "err" ? 9000 : 6000);
    return id;
  }, []);
  const dismiss = useCallback((id: number) => setToasts((v) => v.filter((x) => x.id !== id)), []);

  const refreshBooks = useCallback(async () => {
    try {
      const b = await withRetry(() => client.fetchBooks(), 3);
      booksRef.current = b;
      setBooks(b);
    } catch { /* keep the last book */ }
  }, [client]);

  const refresh = useCallback(async () => {
    let p: ProtocolState | null = null;
    try {
      p = await withRetry(() => client.fetchProtocol(), 3);
      protocolRef.current = p;
      setProtocol(p);
      setProtocolError(null);
    } catch (e) {
      // A failed poll (usually a public-RPC rate limit) keeps the last good state. Only a read that
      // has never succeeded, and is not a rate limit, means the protocol is missing.
      p = protocolRef.current;
      if (!p && !isRateLimit(e) && !/fetch|network|timeout/i.test((e as Error)?.message ?? "")) {
        setProtocol(null);
        setProtocolError(explain(e));
      }
    }
    if (owner && p) {
      // Keep the last good user state when a poll fails; owner changes reset it below.
      // With the books, margin figures include what the program reserves for resting orders.
      try { setUser(await withRetry(() => client.fetchUser(owner, p!, booksRef.current ?? undefined), 3)); } catch { /* keep last */ }
      withRetry(() => connection.getBalance(owner), 3).then((l) => setSol(l / LAMPORTS_PER_SOL)).catch(() => {});
    } else {
      setUser(null);
      setSol(null);
    }
    setLoading(false);
  }, [client, connection, owner]);

  const loadFills = useCallback(() => {
    const p = protocolRef.current;
    if (!owner || !p) return;
    client.fetchAccountFills(pda.perp(owner), 40).then(setFills).catch(() => {});
  }, [client, owner]);

  useEffect(() => { setFills(null); setUser(null); setSol(null); }, [owner]);
  useEffect(() => {
    // One sequential loop, never overlapping: books every 3 s, protocol and user every 6 s.
    // Overlapping intervals pile up retries when the public RPC rate-limits.
    let stop = false, tick = 0, t: number | undefined;
    const loop = async () => {
      if (stop) return;
      if (tick === 0 || (visible() && !busyRef.current)) {
        await refreshBooks();
        if (tick % 2 === 0) await refresh();
        tick++;
      }
      if (!stop) t = window.setTimeout(loop, 3_000);
    };
    loop();
    return () => { stop = true; window.clearTimeout(t); };
  }, [refresh, refreshBooks]);

  const run = useCallback(async (label: string, build: () => Promise<TransactionInstruction[]>) => {
    if (!publicKey) { push({ kind: "err", title: "Connect a wallet first" }); return false; }
    setBusy(label);
    busyRef.current = true;
    const pid = push({ kind: "pending", title: label, body: "Preparing…" });
    try {
      const ixs = await withRetry(build);
      const tx = new Transaction().add(...ixs);
      const { blockhash, lastValidBlockHeight } = await withRetry(() => connection.getLatestBlockhash("confirmed"));
      tx.feePayer = publicKey;
      tx.recentBlockhash = blockhash;
      // Sign in the wallet, send through our own RPC: works on any cluster and surfaces program logs on failure.
      setToasts((v) => v.map((x) => (x.id === pid ? { ...x, body: "Confirm in your wallet…" } : x)));
      const signed = signTransaction ? await signTransaction(tx) : null;
      const sig = signed ? await withRetry(() => connection.sendRawTransaction(signed.serialize(), { preflightCommitment: "confirmed" })) : await sendTransaction(tx, connection);
      setToasts((v) => v.map((x) => (x.id === pid ? { ...x, body: "Confirming…" } : x)));
      // HTTP polling, not a websocket: rejected websockets on public RPCs reconnect in a loop and burn the rate limit.
      const res = { value: await confirmSignature(connection, sig, lastValidBlockHeight) };
      dismiss(pid);
      if (res.value.err) {
        const t = await connection.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 }).catch(() => null);
        push({ kind: "err", title: `${label} failed`, body: explain({ logs: t?.meta?.logMessages ?? [] }), href: explorer("tx", sig) });
        return false;
      }
      push({ kind: "ok", title: label, body: "Confirmed.", href: explorer("tx", sig) });
      await Promise.all([refresh(), refreshBooks()]);
      loadFills();
      return true;
    } catch (e) {
      dismiss(pid);
      push({ kind: "err", title: `${label} failed`, body: explain(e) });
      return false;
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }, [connection, dismiss, loadFills, publicKey, push, refresh, refreshBooks, sendTransaction, signTransaction]);

  const value: Ctx = {
    client, protocol, protocolError, books, user, fills, loadFills, owner, watching: !publicKey && !!watch, sol, loading, busy, refresh, run, toasts, dismiss,
  };
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}

export function AppProviders({ children }: { children: ReactNode }) {
  // The dev-only test wallet is listed only when the local env opts in.
  const wallets = useMemo(() => (process.env.NODE_ENV === "development" && process.env.NEXT_PUBLIC_TEST_WALLET === "1" ? [new TestWalletAdapter()] : []), []);
  // Rate-limit retries are ours (withRetry and the poll loop); web3.js's own retry only adds load and console errors.
  return (
    <ConnectionProvider endpoint={RPC_URL} config={{ commitment: "confirmed", disableRetryOnRateLimit: true }}>
      <WalletProvider wallets={wallets} autoConnect>
        <Inner>{children}</Inner>
      </WalletProvider>
    </ConnectionProvider>
  );
}
