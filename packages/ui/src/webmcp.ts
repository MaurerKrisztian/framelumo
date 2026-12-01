import { useEffect, useRef, useState } from 'react';
import { webmcpAvailable } from '@framelumo/webmcp/detect';
import type { AnyTool } from '@framelumo/webmcp';

interface Loaded<M> {
  module: M;
  register: (tools: AnyTool[]) => () => void;
}

/**
 * Offers tools to AI agents through WebMCP while the component is mounted. `load` imports the module
 * that defines the tools (`() => import('./webmcp')`) and `make` builds them from it. Neither runs in
 * browsers without WebMCP, so there the tools are never even downloaded; with WebMCP they load after
 * the page has rendered. Tools may close over the latest state: each call runs the newest version,
 * and the browser is only told again when a name, description or schema changes.
 */
export function useWebMcpTools<M>(load: () => Promise<M>, make: (module: M) => AnyTool[], enabled = true): void {
  const available = enabled && webmcpAvailable();
  const [loaded, setLoaded] = useState<Loaded<M> | null>(null);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    if (!available || loaded) return;
    let alive = true;
    Promise.all([loader.current(), import('@framelumo/webmcp')]).then(
      ([module, core]) => {
        if (alive) setLoaded({ module, register: core.registerTools });
      },
      (e: unknown) => console.warn('Could not load the tools for AI agents', e),
    );
    return () => {
      alive = false;
    };
  }, [available, loaded]);

  const latest = useRef<AnyTool[]>([]);
  if (available && loaded) latest.current = make(loaded.module);
  const signature = available && loaded ? latest.current.map((t) => `${t.name}\u0000${t.title ?? ''}\u0000${t.description}\u0000${JSON.stringify(t.inputSchema ?? null)}`).join('\u0001') : '';
  useEffect(() => {
    if (!available || !loaded) return;
    return loaded.register(
      latest.current.map((t) => ({
        ...t,
        execute: (input: unknown, ctx: { signal: AbortSignal }) => {
          const current = latest.current.find((x) => x.name === t.name);
          if (!current) throw new Error('This tool is not available right now.');
          return current.execute(input, ctx);
        },
      })),
    );
  }, [signature, available, loaded]); // `signature` stands for the tool list
}

/** Registers the tools every page shares (tool list, My files, opening another tool) when WebMCP exists. */
export function useSiteTools(slug: string | undefined): void {
  useEffect(() => {
    if (slug === undefined || !webmcpAvailable()) return;
    let alive = true;
    let off: (() => void) | null = null;
    void import('@framelumo/webmcp/site').then((m) => {
      if (alive) off = m.registerSiteTools(slug);
    });
    return () => {
      alive = false;
      off?.();
    };
  }, [slug]);
}
