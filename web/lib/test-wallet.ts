// Development-only test wallet. It is listed only when NEXT_PUBLIC_TEST_WALLET=1, which is set in the
// git-ignored .env.local. It signs with a throwaway keypair kept in this browser's localStorage, so the
// app can be exercised end to end on devnet or localnet without a wallet extension. Never enable it in
// a deployment.
import { BaseSignerWalletAdapter, WalletNotConnectedError, WalletReadyState, isVersionedTransaction, type WalletName } from "@solana/wallet-adapter-base";
import { Keypair, type Transaction, type VersionedTransaction } from "@solana/web3.js";

const KEY = "serein-test-wallet";
export const TestWalletName = "Test wallet (dev only)" as WalletName<"Test wallet (dev only)">;
const ICON =
  "data:image/svg+xml;utf8," +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#111113"/><path d="M9 11h14v10H9z" fill="none" stroke="#fff" stroke-width="2"/><circle cx="20" cy="16" r="1.6" fill="#fff"/></svg>');

export class TestWalletAdapter extends BaseSignerWalletAdapter<"Test wallet (dev only)"> {
  name = TestWalletName;
  url = "https://localhost";
  icon = ICON;
  supportedTransactionVersions = new Set(["legacy", 0] as const);
  connecting = false;
  private kp: Keypair | null = null;

  get publicKey() { return this.kp?.publicKey ?? null; }
  get readyState() { return typeof window === "undefined" ? WalletReadyState.Unsupported : WalletReadyState.Loadable; }

  async connect() {
    let kp: Keypair | null = null;
    try {
      const saved = window.localStorage.getItem(KEY);
      if (saved) kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(saved)));
    } catch { /* storage blocked or corrupt: fall through to a fresh key */ }
    if (!kp) {
      kp = Keypair.generate();
      try { window.localStorage.setItem(KEY, JSON.stringify([...kp.secretKey])); } catch { /* session-only key */ }
    }
    this.kp = kp;
    this.emit("connect", kp.publicKey);
  }

  async disconnect() {
    this.kp = null;
    this.emit("disconnect");
  }

  async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
    if (!this.kp) throw new WalletNotConnectedError();
    if (isVersionedTransaction(tx)) tx.sign([this.kp]);
    else tx.partialSign(this.kp);
    return tx;
  }
}
