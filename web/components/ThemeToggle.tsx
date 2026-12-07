"use client";

import { setTheme, useTheme } from "@/lib/theme";
import { Moon, Sun } from "./icons";

export default function ThemeToggle() {
  const theme = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button type="button" className="theme-btn" onClick={() => setTheme(next)} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      {theme === "dark" ? <Sun weight="bold" /> : <Moon weight="bold" />}
    </button>
  );
}
