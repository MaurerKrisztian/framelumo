import { useCallback, useEffect, useRef, useState } from 'react';

/** An object URL for a Blob, revoked automatically when the blob changes or the component unmounts. */
export function useObjectUrl(blob: Blob | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob) {
      setUrl(null);
      return;
    }
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  return url;
}

/**
 * useState that is saved in localStorage, so the user's choices survive a reload. Stored values that
 * fail `validate` (e.g. after a settings change between versions) fall back to `initial`.
 */
export function usePersistentState<T>(key: string, initial: T, validate?: (v: unknown) => v is T): [T, (v: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null) return initial;
      const parsed = JSON.parse(raw) as unknown;
      if (validate) return validate(parsed) ? parsed : initial;
      if (initial && typeof initial === 'object' && !Array.isArray(initial) && parsed && typeof parsed === 'object') {
        return { ...initial, ...(parsed as object) } as T;
      }
      return typeof parsed === typeof initial ? (parsed as T) : initial;
    } catch {
      return initial;
    }
  });
  const keyRef = useRef(key);
  keyRef.current = key;
  const set = useCallback((v: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const next = typeof v === 'function' ? (v as (p: T) => T)(prev) : v;
      try {
        localStorage.setItem(keyRef.current, JSON.stringify(next));
      } catch {
        /* storage full or disabled: keep the in-memory value */
      }
      return next;
    });
  }, []);
  return [value, set];
}

/** Re-renders every `ms` milliseconds while `active` (e.g. for a running timer). */
export function useTicker(active: boolean, ms = 250): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setTick((t) => t + 1), ms);
    return () => clearInterval(id);
  }, [active, ms]);
  return tick;
}

/** Warns before closing the tab while `when` is true (e.g. during an export or recording). */
export function useBeforeUnload(when: boolean, message = 'Work in progress will be lost.') {
  useEffect(() => {
    if (!when) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = message;
      return message;
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [when, message]);
}

/** Calls `fn` for a keyboard shortcut unless the user is typing in a field. */
export function useHotkey(key: string, fn: (e: KeyboardEvent) => void, opts: { enabled?: boolean; mod?: boolean; shift?: boolean } = {}) {
  const ref = useRef(fn);
  ref.current = fn;
  const { enabled = true, mod = false, shift } = opts;
  useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key.toLowerCase() !== key.toLowerCase()) return;
      if (mod !== (e.ctrlKey || e.metaKey)) return;
      if (shift !== undefined && shift !== e.shiftKey) return;
      if (e.altKey) return;
      ref.current(e);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [key, enabled, mod, shift]);
}
