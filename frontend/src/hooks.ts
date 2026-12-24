import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

/** Load `path`. A reply for a path that is no longer current is dropped. */
export function useApi<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null }>({ path: null, data: null, error: null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const id = ++latest.current;
    try {
      const data = await api<T>(path);
      if (id === latest.current) setState({ path, data, error: null });
    } catch (e) {
      if (id === latest.current) setState((s) => ({ path, data: s.path === path ? s.data : null, error: (e as Error).message }));
    }
  }, [path]);
  useEffect(() => {
    void reload();
    return () => { latest.current++; };
  }, [reload]);
  const current = state.path === path;
  return { data: current ? state.data : null, error: current ? state.error : null, stale: state.data, reload };
}

export function usePoll(fn: () => void, ms: number, active: boolean) {
  useEffect(() => {
    if (!active) return;
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  }, [fn, ms, active]);
}

/** Run an action once at a time and keep its error. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null) };
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const m = window.matchMedia(query);
    const update = () => setOn(m.matches);
    update();
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, [query]);
  return on;
}
