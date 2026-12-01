/**
 * Whether the browser offers WebMCP. Kept in its own tiny module so pages can check for it up front
 * and load everything else (the tools, the helpers) only when it exists.
 */

export interface ModelContextLike {
  registerTool(tool: Record<string, unknown>, options?: { signal?: AbortSignal }): unknown;
  unregisterTool?(name: string): unknown;
}

/** The page's model context (`document.modelContext`, or the older `navigator.modelContext`), if any. */
export function modelContext(): ModelContextLike | null {
  try {
    const fromDocument = typeof document !== 'undefined' ? (document as unknown as { modelContext?: ModelContextLike }).modelContext : undefined;
    if (fromDocument && typeof fromDocument.registerTool === 'function') return fromDocument;
    const fromNavigator = typeof navigator !== 'undefined' ? (navigator as unknown as { modelContext?: ModelContextLike }).modelContext : undefined;
    if (fromNavigator && typeof fromNavigator.registerTool === 'function') return fromNavigator;
  } catch {
    /* not available in this context (e.g. a sandboxed frame) */
  }
  return null;
}

/** True when the browser lets agents use this page's tools. */
export const webmcpAvailable = (): boolean => modelContext() !== null;
