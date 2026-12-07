"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useTheme } from "@/lib/theme";

/**
 * Candles come from each asset's deepest Solana DEX pool via GeckoTerminal (free, no key). Orders
 * fill on Serein's own book; the mark price (dashed) follows Pyth and that book.
 */
const CHART: Record<string, { pool: string; pair: string }> = {
  "SOL-PERP": { pool: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", pair: "SOL / USDC" },
  "BTC-PERP": { pool: "HxA6SKW5qA4o12fjVgTpXdq2YnZ5Zv1s7SB4FFomsyLM", pair: "cbBTC / USDC" },
  "ETH-PERP": { pool: "A59MtPWamLSFb4o6fLWprNAsmJbMSxQ3yKBoZcsXDCmk", pair: "WETH / USDC" },
};
export const TIMEFRAMES = { "5m": ["minute", 5], "15m": ["minute", 15], "1h": ["hour", 1], "4h": ["hour", 4], "1D": ["day", 1] } as const;
export type Timeframe = keyof typeof TIMEFRAMES;
export type Candle = { time: UTCTimestamp; open: number; high: number; low: number; close: number; volume?: number };

const cache = new Map<string, { at: number; candles: Candle[] }>();
const TTL = 60_000;

export async function loadCandles(symbol: string, tf: Timeframe, force = false): Promise<Candle[]> {
  const src = CHART[symbol];
  if (!src) return [];
  const key = `${symbol}:${tf}`;
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < TTL) return hit.candles;
  const [unit, aggregate] = TIMEFRAMES[tf];
  const url = `https://api.geckoterminal.com/api/v2/networks/solana/pools/${src.pool}/ohlcv/${unit}?aggregate=${aggregate}&limit=300&currency=usd&token=base`;
  // GeckoTerminal's free tier allows ~30 requests a minute; its 429s carry no CORS header and surface as network errors.
  const unavailable = "Chart data is busy right now. Retrying shortly.";
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => { throw new Error(unavailable); });
  if (!res.ok) throw new Error(res.status === 429 ? unavailable : `Chart data unavailable (HTTP ${res.status}).`);
  const list = ((await res.json())?.data?.attributes?.ohlcv_list ?? []) as number[][];
  const candles = list
    .map(([t, o, h, l, c, v]) => ({ time: t as UTCTimestamp, open: o, high: h, low: l, close: c, volume: v }))
    .sort((a, b) => a.time - b.time);
  cache.set(key, { at: Date.now(), candles });
  return candles;
}

export const chartPair = (symbol: string) => CHART[symbol]?.pair ?? symbol;

/** Change over the last 24 hours, from whatever candles are loaded. */
export function change24h(candles: Candle[]) {
  if (candles.length < 2) return null;
  const last = candles[candles.length - 1];
  const from = last.time - 86_400;
  const base = candles.find((c) => c.time >= from) ?? candles[0];
  if (base === last) return null;
  return last.close / base.open - 1;
}

/** Read a theme token from the chart's own element, so scoped (dark app) tokens apply. */
const css = (el: Element, name: string, fallback: string) => getComputedStyle(el).getPropertyValue(name).trim() || fallback;
const fmt = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: v < 10 ? 4 : 2 });

export type ChartLine = { price: number; title: string; color: string; dashed?: boolean };

/** Chart and candle colours from the page's theme tokens; re-applied when the theme changes. */
function themed(el: Element) {
  const grid = css(el, "--chart-grid", "rgba(13,13,15,0.05)");
  const cross = css(el, "--chart-cross", "rgba(13,13,15,0.25)");
  const label = css(el, "--chart-label", "#111113");
  const up = css(el, "--gain", "#13a05a"), down = css(el, "--loss", "#f2542d");
  return {
    chart: {
      layout: { background: { type: ColorType.Solid, color: "transparent" }, textColor: css(el, "--muted", "#8b8c93"), fontSize: 11, fontFamily: css(el, "--sans", "Inter, system-ui, sans-serif") },
      grid: { vertLines: { color: grid }, horzLines: { color: grid } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: cross, labelBackgroundColor: label }, horzLine: { color: cross, labelBackgroundColor: label } },
    },
    candles: { upColor: up, downColor: down, wickUpColor: up, wickDownColor: down },
  };
}

export default function PriceChart({ symbol, lines, onCandles }: { symbol: string; lines: ChartLine[]; onCandles?: (c: Candle[]) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volume = useRef<ISeriesApi<"Histogram"> | null>(null);
  const priceLines = useRef<IPriceLine[]>([]);
  const fitted = useRef("");
  const [tf, setTf] = useState<Timeframe>("15m");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [hover, setHover] = useState<Candle | null>(null);

  // Create the chart once.
  useEffect(() => {
    if (!host.current) return;
    const t = themed(host.current);
    const c = createChart(host.current, {
      ...t.chart,
      autoSize: true,
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.24 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, rightOffset: 4 },
    });
    const s = c.addSeries(CandlestickSeries, { ...t.candles, borderVisible: false, priceLineVisible: false, lastValueVisible: true });
    // Volume histogram in the bottom fifth, on its own hidden scale.
    const v = c.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, lastValueVisible: false, priceLineVisible: false });
    c.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 }, visible: false });
    volume.current = v;
    c.subscribeCrosshairMove((p) => {
      const d = p.seriesData.get(s) as Candle | undefined;
      setHover(d && "open" in d ? d : null);
    });
    chart.current = c;
    series.current = s;
    return () => { c.remove(); chart.current = null; series.current = null; volume.current = null; priceLines.current = []; };
  }, []);

  // Follow the light/dark switch.
  const theme = useTheme();
  useEffect(() => {
    if (!host.current || !chart.current || !series.current) return;
    const t = themed(host.current);
    chart.current.applyOptions(t.chart);
    series.current.applyOptions(t.candles);
  }, [theme]);

  // Volume bars, tinted by candle direction in the current theme.
  useEffect(() => {
    if (!host.current || !volume.current) return;
    const tint = (hex: string) => (/^#[0-9a-f]{6}$/i.test(hex) ? `${hex}59` : hex);
    const up = tint(css(host.current, "--gain", "#13a05a")), down = tint(css(host.current, "--loss", "#f2542d"));
    volume.current.setData(candles.map((c) => ({ time: c.time, value: c.volume ?? 0, color: c.close >= c.open ? up : down })));
  }, [candles, theme]);

  // Load candles for the market and timeframe; refresh every minute.
  useEffect(() => {
    let live = true, retry = 0, tries = 0;
    const load = (force: boolean) =>
      loadCandles(symbol, tf, force)
        .then((c) => { if (live) { setCandles(c); setError(null); tries = 0; } })
        .catch((e: Error) => {
          if (!live) return;
          setError(e.message);
          window.clearTimeout(retry);
          retry = window.setTimeout(() => load(true), Math.min(60_000, 10_000 * 2 ** tries++));
        })
        .finally(() => { if (live) setLoading(false); });
    setLoading(true);
    setCandles([]);
    load(false);
    const t = window.setInterval(() => { if (document.visibilityState === "visible") load(true); }, TTL);
    return () => { live = false; window.clearInterval(t); window.clearTimeout(retry); };
  }, [symbol, tf]);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const d = candles.length ? candles[candles.length - 1].close : 1;
    const precision = d < 10 ? 4 : 2;
    s.applyOptions({ priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision } });
    s.setData(candles);
    const key = `${symbol}:${tf}`;
    if (candles.length && fitted.current !== key) { chart.current?.timeScale().fitContent(); fitted.current = key; }
    onCandles?.(candles);
  }, [candles, symbol, tf, onCandles]);

  // Mark, entry and liquidation lines.
  const linesKey = JSON.stringify(lines);
  useEffect(() => {
    const s = series.current;
    if (!s) return;
    priceLines.current.forEach((l) => s.removePriceLine(l));
    priceLines.current = lines.filter((l) => l.price > 0).map((l) =>
      s.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.dashed === false ? LineStyle.Solid : LineStyle.Dashed, axisLabelVisible: true, title: l.title }),
    );
  }, [linesKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = hover ?? candles[candles.length - 1];
  const up = shown ? shown.close >= shown.open : true;
  return (
    <div className="pchart">
      <div className="pchart-h">
        <div className="pchart-tf" role="radiogroup" aria-label="Timeframe">
          {(Object.keys(TIMEFRAMES) as Timeframe[]).map((k) => (
            <button key={k} type="button" role="radio" aria-checked={tf === k} onClick={() => setTf(k)}>{k}</button>
          ))}
        </div>
        {shown && (
          <div className={`pchart-ohlc num ${up ? "up" : "down"}`}>
            <span>O <b>{fmt(shown.open)}</b></span><span>H <b>{fmt(shown.high)}</b></span>
            <span>L <b>{fmt(shown.low)}</b></span><span>C <b>{fmt(shown.close)}</b></span>
          </div>
        )}
        <span className="pchart-src">{chartPair(symbol)} · GeckoTerminal</span>
      </div>
      <div className="pchart-body">
        <div ref={host} className="pchart-canvas" aria-label={`${symbol} price chart, ${tf} candles`} role="img" />
        {(loading && !candles.length) && <div className="pchart-state"><span className="spin" />Loading chart…</div>}
        {(error && !candles.length) && <div className="pchart-state">{error}</div>}
      </div>
    </div>
  );
}
