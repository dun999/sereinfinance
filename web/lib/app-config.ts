// The trading app is only live where NEXT_PUBLIC_SEREIN_APP=1 (set in web/.env.local for local work).
// Any deployment without it serves the "Coming soon" page at /app.
export const APP_ENABLED = process.env.NEXT_PUBLIC_SEREIN_APP === "1";
export const CLUSTER = (process.env.NEXT_PUBLIC_SOLANA_CLUSTER ?? "devnet") as "devnet" | "localnet";
const RPC = process.env.NEXT_PUBLIC_SOLANA_RPC ?? (CLUSTER === "localnet" ? "http://127.0.0.1:8899" : "https://api.devnet.solana.com");
// A path such as /api/rpc means this site's own RPC proxy (app/api/rpc), which keeps a provider key on the server.
export const RPC_URL = RPC.startsWith("/") ? (typeof window === "undefined" ? "http://localhost" : window.location.origin) + RPC : RPC;

export const explorer = (kind: "tx" | "address", id: string) =>
  `https://explorer.solana.com/${kind}/${id}?cluster=${CLUSTER === "localnet" ? `custom&customUrl=${encodeURIComponent(RPC_URL)}` : "devnet"}`;
