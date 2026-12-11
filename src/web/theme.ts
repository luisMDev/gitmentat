import { useEffect, useSyncExternalStore } from "react";

/** "system" follows the OS setting; the choice is browser view state (localStorage). Dark by default. */
export type ThemeChoice = "system" | "light" | "dark";

const KEY = "gat.theme";
const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
const listeners = new Set<() => void>();

function readChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" || v === "system" ? v : "dark";
  } catch {
    return "dark";
  }
}

let choice: ThemeChoice = readChoice();

function resolved(c: ThemeChoice): "light" | "dark" {
  if (c !== "system") return c;
  return media?.matches === false ? "light" : "dark";
}

/** Puts the `.dark` class on <html> for the current choice (shadcn/ui convention). */
export function applyTheme(): void {
  document.documentElement.classList.toggle("dark", resolved(choice) === "dark");
}

export function setTheme(next: ThemeChoice): void {
  choice = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Private mode or blocked storage: the choice lasts for this session only.
  }
  applyTheme();
  for (const l of listeners) l();
}

export function useTheme(): [ThemeChoice, (c: ThemeChoice) => void] {
  const current = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => choice,
  );
  // Follow OS changes while the choice is "system".
  useEffect(() => {
    if (!media) return;
    const onChange = () => applyTheme();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return [current, setTheme];
}
