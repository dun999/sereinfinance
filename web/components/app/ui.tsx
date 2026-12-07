"use client";

import { useState, type ReactNode } from "react";
import { fromUnits, parseAmount, usdc } from "@/lib/fmt";
import { useApp } from "./state";

export function Card({ title, sub, right, children, className = "" }: { title?: ReactNode; sub?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`dcard ${className}`}>
      {(title || right) && (
        <header className="dcard-h">
          <div>{title && <h3>{title}</h3>}{sub && <p>{sub}</p>}</div>
          {right}
        </header>
      )}
      {children}
    </section>
  );
}

export function Kpi({ label, value, note, tone, icon }: { label: ReactNode; value: ReactNode; note?: ReactNode; tone?: "gain" | "loss" | "accent"; icon?: ReactNode }) {
  return (
    <div className="dkpi">
      <span className="dkpi-l">{icon}{label}</span>
      <b className={`num ${tone ?? ""}`}>{value}</b>
      {note && <em>{note}</em>}
    </div>
  );
}

export function Rows({ rows }: { rows: [ReactNode, ReactNode, string?][] }) {
  return (
    <div className="drows num">
      {rows.map(([k, v, tone], i) => (
        <div key={i}><span>{k}</span><b className={tone}>{v}</b></div>
      ))}
    </div>
  );
}

export function Seg<T extends string | number | bigint>({ value, options, onChange, disabled, label }: {
  value: T; options: { v: T; label: ReactNode; disabled?: boolean; hint?: string }[]; onChange: (v: T) => void; disabled?: boolean; label: string;
}) {
  return (
    <div className="dseg" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.v)} type="button" role="radio" aria-checked={o.v === value} disabled={disabled || o.disabled} title={o.hint} onClick={() => onChange(o.v)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Amount input in USDC base units. Keeps the raw string so typing "12." works. */
export function AmountField({ label, value, onChange, max, maxLabel = "Max", suffix = "USDC", hint }: {
  label: string; value: string; onChange: (s: string) => void; max?: bigint; maxLabel?: string; suffix?: string; hint?: ReactNode;
}) {
  const parsed = parseAmount(value);
  const over = parsed != null && max != null && parsed > max;
  return (
    <label className={`dfield${over ? " bad" : ""}`}>
      <span className="dfield-l">{label}{max != null && <button type="button" onClick={(e) => { e.preventDefault(); onChange(fromUnits(max)); }}>{maxLabel} {usdc(max)}</button>}</span>
      <span className="dfield-in">
        <input inputMode="decimal" placeholder="0.00" value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d.,]/g, ""))} />
        <i>{suffix}</i>
      </span>
      {(hint || over) && <span className="dfield-h">{over ? "More than available." : hint}</span>}
    </label>
  );
}

/** A transaction button: disabled with a reason, shows progress while its transaction is in flight. */
export function TxButton({ label, onClick, disabled, reason, tone = "ink", full, inline }: {
  label: string; onClick: () => void; disabled?: boolean; reason?: string | null; tone?: "ink" | "white" | "long" | "short"; full?: boolean;
  /** Show why it is disabled inside the button, as exchanges do, instead of underneath. */
  inline?: boolean;
}) {
  const { busy, owner, watching } = useApp();
  const mine = busy === label;
  const why = watching ? "Read-only view. Connect a wallet to act." : !owner ? "Connect a wallet first." : reason;
  return (
    <div className={`dtx${full ? " full" : ""}`}>
      <button type="button" className={`btn btn-${tone}`} disabled={!!busy || disabled || !!why} onClick={onClick} aria-busy={mine}>
        {mine && <span className="spin" aria-hidden="true" />}{mine ? "Working…" : inline && why ? why : label}
      </button>
      {why && !inline && <span className="dtx-why">{why}</span>}
    </div>
  );
}

export function Check({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <li className={ok ? "ok" : "no"}><i aria-hidden="true" />{children}</li>;
}

export function useAmount(initial = "") {
  const [s, set] = useState(initial);
  return [s, set, parseAmount(s)] as const;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="dempty">
      <b>{title}</b>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}
