// Light/dark theme: the choice lives on <html data-theme> and in localStorage. Client components only.
import { useSyncExternalStore } from "react";
import { THEME_KEY } from "./theme-init";

export type Theme = "light" | "dark";
const EVENT = "serein-theme";
const read = (): Theme => (document.documentElement.dataset.theme === "light" ? "light" : "dark");

function subscribe(cb: () => void) {
  // Another tab changed the theme: follow it.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== THEME_KEY) return;
    document.documentElement.dataset.theme = e.newValue === "light" ? "light" : "dark";
    cb();
  };
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", onStorage);
  return () => { window.removeEventListener(EVENT, cb); window.removeEventListener("storage", onStorage); };
}

export function setTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch { /* storage blocked: this page only */ }
  window.dispatchEvent(new Event(EVENT));
}

export const useTheme = () => useSyncExternalStore<Theme>(subscribe, read, () => "dark");
