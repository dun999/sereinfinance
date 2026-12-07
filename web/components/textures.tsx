"use client";

import { useEffect, useRef } from "react";
import { CHROMA, chroma } from "@/lib/chroma";
import { hash } from "@/lib/riso";
import { useTheme } from "@/lib/theme";

type Ctx = { cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; W: number; H: number };

/** Shared canvas lifecycle: DPR sizing, resize, offscreen pause, reduced motion, pointer tracking. */
function useCanvas(
  setup: (c: Ctx) => void,
  frame: (c: Ctx, t: number, ptr: { x: number; y: number; on: boolean }) => void,
  deps: unknown[],
) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const c: Ctx = { cv, ctx, W: 0, H: 0 };
    const ptr = { x: -9999, y: -9999, on: false, tx: -9999, ty: -9999 };
    let raf = 0, visible = true;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const size = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      c.W = cv.clientWidth;
      c.H = cv.clientHeight;
      cv.width = Math.round(c.W * dpr);
      cv.height = Math.round(c.H * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (c.W > 0 && c.H > 0) setup(c);
    };
    // A canvas inside a hidden column has no size: never draw (drawImage on a 0×0 canvas throws).
    const draw = (t: number) => { if (c.W > 0 && c.H > 0) frame(c, t, ptr); };
    size();
    draw(0);
    const onMove = (e: PointerEvent) => {
      const r = cv.getBoundingClientRect();
      ptr.tx = e.clientX - r.left;
      ptr.ty = e.clientY - r.top;
      ptr.on = ptr.tx >= 0 && ptr.ty >= 0 && ptr.tx <= r.width && ptr.ty <= r.height;
      if (ptr.x < -9000) { ptr.x = ptr.tx; ptr.y = ptr.ty; }
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    const loop = (t: number) => {
      if (visible) {
        ptr.x += (ptr.tx - ptr.x) * 0.08;
        ptr.y += (ptr.ty - ptr.y) * 0.08;
        draw(t / 1000);
      }
      raf = requestAnimationFrame(loop);
    };
    if (!reduce) raf = requestAnimationFrame(loop);
    let rt = 0;
    const ro = new ResizeObserver(() => { window.clearTimeout(rt); rt = window.setTimeout(() => { size(); draw(performance.now() / 1000); }, 120); });
    ro.observe(cv);
    const io = new IntersectionObserver((es) => { visible = es[0].isIntersecting; });
    io.observe(cv);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); window.removeEventListener("pointermove", onMove); window.clearTimeout(rt); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}

/**
 * Waving lines: a field of thin chromatic strands that drift like silk and lift under the cursor.
 * `from`/`to` bound the band of lines as fractions of the canvas height.
 */
export function WaveField({ className, lines = 44, from = 0.38, to = 1.02, alpha = 0.5, amp = 0.07 }: { className?: string; lines?: number; from?: number; to?: number; alpha?: number; amp?: number }) {
  let grad: CanvasGradient | null = null;
  const ref = useCanvas(
    ({ ctx, W }) => {
      grad = ctx.createLinearGradient(0, 0, W, 0);
      CHROMA.forEach((c, i) => grad!.addColorStop(i / (CHROMA.length - 1), c));
    },
    ({ ctx, W, H }, t, ptr) => {
      ctx.clearRect(0, 0, W, H);
      if (!grad) return;
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1;
      const A = H * amp;
      for (let j = 0; j < lines; j++) {
        const f = j / (lines - 1);
        const y0 = H * (from + (to - from) * f);
        const env = Math.sin(Math.PI * Math.min(1, f * 1.15));
        ctx.globalAlpha = alpha * (0.18 + 0.82 * env);
        ctx.beginPath();
        for (let x = -10; x <= W + 10; x += 7) {
          const u = x / W;
          let y = y0 + A * (0.4 + 0.6 * env) * (
            0.62 * Math.sin(u * 5.3 + t * 0.32 + f * 2.6) +
            0.28 * Math.sin(u * 11.7 - t * 0.21 + f * 5.3) +
            0.5 * Math.sin(u * 2.2 + t * 0.13 - f * 1.9));
          if (ptr.on) {
            const dx = x - ptr.x, dy = y0 - ptr.y;
            y -= 38 * Math.exp(-(dx * dx) / (2 * 140 * 140) - (dy * dy) / (2 * 110 * 110));
          }
          if (x === -10) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
    [lines, from, to, alpha, amp],
  );
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}

/**
 * Hexagonal grid: hairline cells with a chromatic pulse sweeping diagonally, a few cells
 * twinkling, and cells lighting up around the cursor.
 */
export function HexField({ className, r = 15, dark: onDark = false, strength = 1 }: { className?: string; r?: number; dark?: boolean; strength?: number }) {
  const theme = useTheme();
  const dark = onDark || theme === "dark";
  let cells: { x: number; y: number; k: number }[] = [];
  let base: HTMLCanvasElement | null = null;
  const hexPath = (ctx: CanvasRenderingContext2D, x: number, y: number, s: number) => {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i + Math.PI / 6;
      const px = x + s * Math.cos(a), py = y + s * Math.sin(a);
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.closePath();
  };
  const ref = useCanvas(
    ({ cv, W, H }) => {
      const w = Math.sqrt(3) * r, vh = 1.5 * r;
      cells = [];
      let k = 0;
      for (let row = -1; row * vh < H + r; row++)
        for (let col = -1; col * w < W + w; col++) cells.push({ x: col * w + (row & 1 ? w / 2 : 0), y: row * vh, k: k++ });
      base = document.createElement("canvas");
      base.width = cv.width;
      base.height = cv.height;
      const b = base.getContext("2d")!;
      b.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
      b.strokeStyle = dark ? "rgba(255,255,255,.07)" : "rgba(13,13,15,.075)";
      b.lineWidth = 1;
      for (const c of cells) { hexPath(b, c.x, c.y, r - 1.5); b.stroke(); }
    },
    ({ ctx, W, H }, t, ptr) => {
      ctx.clearRect(0, 0, W, H);
      if (base) ctx.drawImage(base, 0, 0, W, H);
      const slot = Math.floor(t * 0.7);
      for (const c of cells) {
        const u = c.x / W, v = c.y / H;
        const p = Math.sin((u * 1.1 + v * 0.55 - t * 0.09) * Math.PI * 2 * 1.4);
        let it = p > 0.9 ? (p - 0.9) / 0.1 : 0;
        if (hash(c.k, slot) > 0.992) it = Math.max(it, 0.8 * Math.sin(((t * 0.7) % 1) * Math.PI));
        if (ptr.on) {
          const dx = c.x - ptr.x, dy = c.y - ptr.y;
          it = Math.max(it, Math.exp(-(dx * dx + dy * dy) / (2 * 70 * 70)));
        }
        if (it < 0.03) continue;
        hexPath(ctx, c.x, c.y, r - 2);
        ctx.fillStyle = chroma(u * 0.8 + v * 0.2, (dark ? 0.4 : 0.32) * it * strength);
        ctx.fill();
      }
    },
    [r, dark, strength],
  );
  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
