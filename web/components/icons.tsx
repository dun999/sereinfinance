import TokenUSDC from "@web3icons/react/icons/tokens/TokenUSDC";
import TokenUSDT from "@web3icons/react/icons/tokens/TokenUSDT";
import TokenPYUSD from "@web3icons/react/icons/tokens/TokenPYUSD";
import TokenBTC from "@web3icons/react/icons/tokens/TokenBTC";
import TokenETH from "@web3icons/react/icons/tokens/TokenETH";
import TokenUSDE from "@web3icons/react/icons/tokens/TokenUSDE";
import { siNvidia, siSolana } from "simple-icons";
import { useId, type ComponentType } from "react";

export const Arrow = () => (
  <svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" strokeWidth="1.6" /></svg>
);

/** Serein mark: a disc cut by one calm wave. Ink above the horizon, the chromatic accent below. */
export function Mark({ size = 26, dark = false }: { size?: number; dark?: boolean }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <linearGradient id={`mg${id}`} gradientUnits="userSpaceOnUse" x1="2" x2="22" y1="0" y2="0">
          <stop offset="0" stopColor="#3A6BFF" /><stop offset=".35" stopColor="#8A5CF6" /><stop offset=".68" stopColor="#EC4899" /><stop offset="1" stopColor="#FF7A3D" />
        </linearGradient>
        <clipPath id={`md${id}`}><circle cx="12" cy="12" r="10" /></clipPath>
      </defs>
      <g clipPath={`url(#md${id})`}>
        <path d="M0 11.1C7 5.1 17 17.1 24 11.1V0H0Z" style={{ fill: dark ? "#FFFFFF" : "var(--ink, #0D0D0F)" }} />
        <path d="M0 12.9C7 6.9 17 18.9 24 12.9V24H0Z" fill={`url(#mg${id})`} />
      </g>
    </svg>
  );
}

const TOKENS: Record<string, ComponentType<{ variant?: "branded" | "mono" | "background"; size?: number }>> = {
  USDC: TokenUSDC, USDT: TokenUSDT, PYUSD: TokenPYUSD, BTC: TokenBTC, ETH: TokenETH, USDe: TokenUSDE, sUSDe: TokenUSDE,
};

export function TokenIcon({ symbol, size = 20 }: { symbol: string; size?: number }) {
  if (symbol === "SOL") return <SolanaLogo size={size} />;
  const T = TOKENS[symbol];
  return T ? <T variant="branded" size={size} /> : null;
}

/** Protocol logo (official app icon) with the deposited token pinned to its corner. */
export function ProtocolLogo({ slug, token, size = 30, name }: { slug: string; token?: string; size?: number; name: string }) {
  return (
    <span className="plogo" style={{ width: size, height: size }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/logos/${slug}.webp`} alt={`${name} logo`} width={size} height={size} />
      {token && <span className="plogo-tok"><TokenIcon symbol={token} size={Math.round(size * 0.5)} /></span>}
    </span>
  );
}

/** Solana mark in its official purple→green gradient; gradient id is per-instance so hidden copies can't break it. */
export function SolanaLogo({ size = 22 }: { size?: number }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" role="img" aria-label="Solana">
      <defs><linearGradient id={`sol${id}`} x1="0" y1="1" x2="1" y2="0"><stop offset="0" stopColor="#9945FF" /><stop offset="1" stopColor="#14F195" /></linearGradient></defs>
      <path d={siSolana.path} fill={`url(#sol${id})`} />
    </svg>
  );
}

export const NvidiaLogo = ({ size = 22 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-label="NVIDIA" role="img"><path d={siNvidia.path} fill={`#${siNvidia.hex}`} /></svg>
);

/** S&P 500 index tile: a ticker plate, not a pictogram, as trading apps show indices. */
export const IndexTile = ({ size = 44, label = "US500" }: { size?: number; label?: string }) => (
  <span className="asset-ic idx" style={{ width: size, height: size }}>{label.replace("US", "")}</span>
);

export { HandCoins } from "@phosphor-icons/react/dist/ssr/HandCoins";
export { HourglassMedium } from "@phosphor-icons/react/dist/ssr/HourglassMedium";
export { Wallet } from "@phosphor-icons/react/dist/ssr/Wallet";
export { Timer } from "@phosphor-icons/react/dist/ssr/Timer";
export { CheckCircle } from "@phosphor-icons/react/dist/ssr/CheckCircle";
export { Plus } from "@phosphor-icons/react/dist/ssr/Plus";
export { Percent } from "@phosphor-icons/react/dist/ssr/Percent";
export { ShieldCheck } from "@phosphor-icons/react/dist/ssr/ShieldCheck";
export { SquaresFour } from "@phosphor-icons/react/dist/ssr/SquaresFour";
export { Vault } from "@phosphor-icons/react/dist/ssr/Vault";
export { ChartLineUp } from "@phosphor-icons/react/dist/ssr/ChartLineUp";
export { ListBullets } from "@phosphor-icons/react/dist/ssr/ListBullets";
export { Lightning } from "@phosphor-icons/react/dist/ssr/Lightning";
export { Coins } from "@phosphor-icons/react/dist/ssr/Coins";
export { Drop } from "@phosphor-icons/react/dist/ssr/Drop";
export { ArrowSquareOut } from "@phosphor-icons/react/dist/ssr/ArrowSquareOut";
export { ArrowLeft } from "@phosphor-icons/react/dist/ssr/ArrowLeft";
export { Clock } from "@phosphor-icons/react/dist/ssr/Clock";
export { Eye } from "@phosphor-icons/react/dist/ssr/Eye";
export { CaretDown } from "@phosphor-icons/react/dist/ssr/CaretDown";
export { Sun } from "@phosphor-icons/react/dist/ssr/Sun";
export { Moon } from "@phosphor-icons/react/dist/ssr/Moon";
