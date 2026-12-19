"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  getSupabaseClient,
  type ProblemStatement,
  type RawPost,
} from "@/lib/supabaseClient";
import { fetchDiscoveryData } from "@/lib/problemData";

type DiscoveryContextValue = {
  items: ProblemStatement[];
  postsById: Record<string, RawPost>;
  loading: boolean;
  error: string | null;
  hasLoaded: boolean;
  ensureLoaded: () => Promise<void>;
  reload: () => Promise<void>;
};

const DiscoveryContext = createContext<DiscoveryContextValue | null>(null);

export function DiscoveryProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ProblemStatement[]>([]);
  const [postsById, setPostsById] = useState<Record<string, RawPost>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasLoaded, setHasLoaded] = useState(false);

  const hasLoadedRef = useRef(false);
  const inFlightRef = useRef<Promise<void> | null>(null);

  const runFetch = useCallback(async () => {
    setLoading(true);
    setError(null);

    const { client, error: configError } = getSupabaseClient();
    if (!client || configError) {
      setError(configError ?? "Supabase client could not be initialized.");
      setLoading(false);
      return;
    }

    const result = await fetchDiscoveryData(client);
    if (result.error) {
      setError(result.error);
    } else {
      setItems(result.statements);
      setPostsById(result.postsById);
      hasLoadedRef.current = true;
      setHasLoaded(true);
    }
    setLoading(false);
  }, []);

  const ensureLoaded = useCallback(async () => {
    if (hasLoadedRef.current) return;
    if (inFlightRef.current) {
      return inFlightRef.current;
    }
    const promise = runFetch().finally(() => {
      inFlightRef.current = null;
    });
    inFlightRef.current = promise;
    return promise;
  }, [runFetch]);

  const reload = useCallback(async () => {
    if (inFlightRef.current) {
      return inFlightRef.current;
    }
    hasLoadedRef.current = false;
    setHasLoaded(false);
    const promise = runFetch().finally(() => {
      inFlightRef.current = null;
    });
    inFlightRef.current = promise;
    return promise;
  }, [runFetch]);

  const value = useMemo<DiscoveryContextValue>(
    () => ({
      items,
      postsById,
      loading,
      error,
      hasLoaded,
      ensureLoaded,
      reload,
    }),
    [items, postsById, loading, error, hasLoaded, ensureLoaded, reload]
  );

  return (
    <DiscoveryContext.Provider value={value}>
      {children}
    </DiscoveryContext.Provider>
  );
}

export function useDiscovery(): DiscoveryContextValue {
  const ctx = useContext(DiscoveryContext);
  if (!ctx) {
    throw new Error("useDiscovery must be used within a DiscoveryProvider");
  }
  return ctx;
}
