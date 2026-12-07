"use client";

import { animate, motion, useInView, useScroll, useSpring, useTransform, type MotionValue } from "motion/react";
import { Fragment, useEffect, useRef, type ReactNode } from "react";

export const EASE = [0.16, 1, 0.3, 1] as const;

/** Fade-and-rise as the block enters the viewport. */
export function Reveal({ children, delay = 0, y = 26, className }: { children: ReactNode; delay?: number; y?: number; className?: string }) {
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -12% 0px" }}
      transition={{ duration: 0.9, ease: EASE, delay }}
    >
      {children}
    </motion.div>
  );
}

/** Headline whose words slide up out of a mask. Lines are separate strings; prefix a line with "~" for the soft tone. */
/** `brand` lists words painted in the Solana logo gradient (e.g. ["Solana."]). */
export function Words({ lines, as = "h2", className, delay = 0, brand = [] }: { lines: string[]; as?: "h1" | "h2" | "h3"; className?: string; delay?: number; brand?: string[] }) {
  const Tag = as;
  let k = 0;
  return (
    <Tag className={className} aria-label={lines.map((l) => l.replace(/^~/, "")).join(" ")}>
      {lines.map((line, li) => {
        const soft = line.startsWith("~");
        const words = line.replace(/^~/, "").split(" ");
        return (
          <span key={li} className={`line${soft ? " soft" : ""}`} aria-hidden="true">
            {words.map((wd, wi) => {
              const i = k++;
              return (
                <Fragment key={wi}>
                  <span className="wmask">
                    <motion.span
                      className={`wword${brand.includes(wd) ? " sol-grad" : ""}`}
                      initial={{ y: "105%" }}
                      whileInView={{ y: "0%" }}
                      viewport={{ once: true, margin: "0px 0px -8% 0px" }}
                      transition={{ duration: 1, ease: EASE, delay: delay + i * 0.055 }}
                    >
                      {wd}
                    </motion.span>
                  </span>
                  {wi < words.length - 1 ? " " : null}
                </Fragment>
              );
            })}
          </span>
        );
      })}
    </Tag>
  );
}

/** Paragraph that inks itself in, word by word, as you scroll through it. Wrap words in *stars* to emphasise. */
export function ScrollText({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start 0.82", "end 0.45"] });
  const words = text.split(" ");
  return (
    <p ref={ref} className={`scroll-text ${className ?? ""}`}>
      {words.map((w, i) => (
        <Word key={i} p={scrollYProgress} a={i / words.length} b={(i + 1) / words.length} em={w.startsWith("*")}>
          {w.replace(/\*/g, "")}
        </Word>
      ))}
    </p>
  );
}
function Word({ p, a, b, em, children }: { p: MotionValue<number>; a: number; b: number; em: boolean; children: string }) {
  const o = useTransform(p, [a, b], [0.13, 1]);
  return (
    <>
      <motion.span className={em ? "em" : undefined} style={{ opacity: o }}>{children}</motion.span>{" "}
    </>
  );
}

/** Number that counts up the first time it is seen. Renders the final value on the server. */
export function CountUp({ value, format, duration = 1.6, className }: { value: number; format: (v: number) => string; duration?: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, margin: "0px 0px -10% 0px" });
  const started = useRef(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!inView) {
      if (!started.current) el.textContent = format(0);
      return;
    }
    started.current = true;
    const c = animate(0, value, { duration, ease: EASE, onUpdate: (v) => { el.textContent = format(v); } });
    return () => c.stop();
  }, [inView, value, format, duration]);
  return <span ref={ref} className={`num ${className ?? ""}`}>{format(value)}</span>;
}

/** Number that springs to each new value (for interactive readouts). */
export function SpringNumber({ value, format }: { value: number; format: (v: number) => string }) {
  const mv = useSpring(value, { stiffness: 140, damping: 22 });
  useEffect(() => { mv.set(value); }, [mv, value]);
  const text = useTransform(mv, (v) => format(v));
  return <motion.span className="num">{text}</motion.span>;
}
