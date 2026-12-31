"use client";

import { useCallback, useEffect, useState } from "react";

export const WAREHOUSE_SCOPE_STORAGE_KEY = "uas_active_warehouse_scope";
export const WAREHOUSE_SCOPE_EVENT = "uas:warehouse-scope";

export function readActiveWarehouseScope(): string {
  if (typeof window === "undefined") return "ALL";
  try {
    const raw = window.sessionStorage.getItem(WAREHOUSE_SCOPE_STORAGE_KEY);
    return raw && raw.trim() ? raw.trim() : "ALL";
  } catch {
    return "ALL";
  }
}

export function writeActiveWarehouseScope(nextScope: string): void {
  const normalized = nextScope && nextScope.trim() ? nextScope.trim() : "ALL";
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(WAREHOUSE_SCOPE_STORAGE_KEY, normalized);
  } catch {
    // ignore storage quota / privacy mode errors
  }
  window.dispatchEvent(new CustomEvent<string>(WAREHOUSE_SCOPE_EVENT, { detail: normalized }));
}

/**
 * Shared hook synchronizing the global TopCommandBar warehouse scope selector
 * across workspace modules (Dashboard, Inventory, Sales, Fulfillment & Dispatch).
 */
export function useActiveWarehouseScope(
  onExternalChange?: (nextScope: string) => void
): [string, (nextScope: string) => void] {
  const [scope, setScope] = useState<string>("ALL");

  useEffect(() => {
    const initial = readActiveWarehouseScope();
    if (initial !== "ALL") {
      Promise.resolve().then(() => {
        setScope(initial);
        onExternalChange?.(initial);
      });
    }

    const handleScopeEvent = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      const next = detail && detail.trim() ? detail.trim() : "ALL";
      setScope(next);
      onExternalChange?.(next);
    };

    window.addEventListener(WAREHOUSE_SCOPE_EVENT, handleScopeEvent);
    return () => {
      window.removeEventListener(WAREHOUSE_SCOPE_EVENT, handleScopeEvent);
    };
  }, [onExternalChange]);

  const updateScope = useCallback((nextScope: string) => {
    const normalized = nextScope && nextScope.trim() ? nextScope.trim() : "ALL";
    setScope(normalized);
    writeActiveWarehouseScope(normalized);
  }, []);

  return [scope, updateScope];
}
