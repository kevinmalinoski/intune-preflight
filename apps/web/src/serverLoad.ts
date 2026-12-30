import { useEffect, useSyncExternalStore } from "react";
import type { ServerLoadStatus, TenantLoadProgress } from "@intune-preflight/shared";
import { getLoadProgress, subscribeLoadProgress } from "./loadProgress.ts";

/**
 * How far the self-hosted server's tenant load is. The browser build reads
 * Graph itself and so knows (see loadProgress.ts); here the read happens in
 * another process, and this asks it.
 */
const BUSY_MS = 500;
/** Slow enough to cost nothing, quick enough to catch the server re-reading an expired cache. */
const IDLE_MS = 3000;

const NONE: ServerLoadStatus = {};
let current: ServerLoadStatus = NONE;
const listeners = new Set<() => void>();
const get = () => current;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const set = (next: ServerLoadStatus) => {
  current = next;
  for (const listener of listeners) listener();
};

/** The last status read, for components below the one that polls. */
export const useServerLoadStatus = (): ServerLoadStatus => useSyncExternalStore(subscribe, get);

/** Polls while `enabled`, faster while a load is running or `expecting` one. Call it once. */
export function useServerLoad(enabled: boolean, expecting: boolean): ServerLoadStatus {
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let next = NONE;
      try {
        const res = await fetch("/api/load-progress");
        if (res.ok) next = await res.json();
      } catch {
        // Server restarting: show nothing rather than a frozen percentage.
      }
      if (stopped) return;
      set(next);
      timer = setTimeout(poll, expecting || next.progress ? BUSY_MS : IDLE_MS);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      set(NONE);
    };
  }, [enabled, expecting]);
  return useServerLoadStatus();
}

/**
 * The load in flight, whichever build is running it: this tab's own read of
 * Graph in the browser build, or the server's in the self-hosted one.
 */
export function useTenantProgress(): TenantLoadProgress | undefined {
  const live = useSyncExternalStore(subscribeLoadProgress, getLoadProgress);
  const server = useServerLoadStatus();
  return live.phase === "loading" ? live.detail : server.progress;
}
