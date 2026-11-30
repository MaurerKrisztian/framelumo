import type { Plugin } from 'vite';
export function offlineServiceWorker(options: { cachePrefix: string; onDemand?: RegExp; extra?: string[] }): Plugin;
