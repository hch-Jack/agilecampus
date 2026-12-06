"use client";

import { useCallback, useSyncExternalStore } from "react";

export type UiTheme = "soft" | "glass";

export const UI_THEME_STORAGE_KEY = "ui-theme";
export const DEFAULT_UI_THEME: UiTheme = "soft";

const listeners = new Set<() => void>();

export function isUiTheme(value: unknown): value is UiTheme {
  return value === "soft" || value === "glass";
}

function readUiTheme(): UiTheme {
  if (typeof document === "undefined") return DEFAULT_UI_THEME;
  const fromDom = document.documentElement.dataset.ui;
  if (isUiTheme(fromDom)) return fromDom;
  try {
    const fromStorage = window.localStorage.getItem(UI_THEME_STORAGE_KEY);
    if (isUiTheme(fromStorage)) return fromStorage;
  } catch {
    // 隐私模式或禁用存储时回落默认值
  }
  return DEFAULT_UI_THEME;
}

export function getUiTheme(): UiTheme {
  return readUiTheme();
}

export function setUiTheme(theme: UiTheme): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.ui = theme;
  }
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(UI_THEME_STORAGE_KEY, theme);
    } catch {
      // 忽略存储写入异常
    }
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (e: StorageEvent) => {
    if (e.key !== UI_THEME_STORAGE_KEY) return;
    const next = isUiTheme(e.newValue) ? e.newValue : DEFAULT_UI_THEME;
    document.documentElement.dataset.ui = next;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useUiTheme() {
  const theme = useSyncExternalStore(subscribe, readUiTheme, () => DEFAULT_UI_THEME);
  const setTheme = useCallback((next: UiTheme) => {
    setUiTheme(next);
  }, []);
  const toggleTheme = useCallback(() => {
    setUiTheme(readUiTheme() === "soft" ? "glass" : "soft");
  }, []);
  return { theme, setTheme, toggleTheme };
}
