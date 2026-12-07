# Serein web

The Next.js site for Serein: the landing page at `/` and the trading app at `/app`. See the [root README](../README.md) for what Serein is and how to run the whole stack.

```sh
npm ci
npm run dev        # http://localhost:3000
npm run build
```

`/app` shows "Coming soon" unless `web/.env.local` sets `NEXT_PUBLIC_SEREIN_APP=1`. The app talks to devnet by default; set `NEXT_PUBLIC_SOLANA_CLUSTER=localnet` to use a local validator started by `../protocol/scripts/localnet.sh`.

| Path | Contents |
| --- | --- |
| `app/page.tsx`, `components/*.tsx` | Landing page |
| `app/app/`, `components/app/` | Trading app: trade, portfolio, collateral, margin, payback, liquidity vault and faucet |
| `lib/protocol/` | Copy of the protocol SDK. After changing `../protocol/sdk/src`, run `npm run sync-sdk`. |
| `data/snapshot.json` | Economic model output used by the landing page. Refresh it with `npm run sync-data`. |

Add `?watch=<address>` to `/app` to view any account read-only.
