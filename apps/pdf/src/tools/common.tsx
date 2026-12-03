import { useMemo, type ReactNode } from 'react';
import type { ImagePageOptions } from '../engine/images';
import type { Source } from '../engine/protocol';
import { imageSource, pdfSource, type WorkItem } from '../state/workspace';
import type { GridSource } from '../components/PageGrid';

/** A worker source for any open file (pictures become pages laid out as `layout` says). */
export function sourceOf(item: WorkItem, layout: ImagePageOptions = { size: 'fit', orientation: 'auto', margin: 0 }): Promise<Source> {
  return item.kind === 'pdf' ? pdfSource(item) : imageSource(item, layout);
}

/** Thumbnail sources for the page grid, by item id. */
export function useGridSources(items: WorkItem[]): Map<string, GridSource> {
  return useMemo(() => new Map(items.map((x) => [x.id, x.kind === 'pdf' ? { pdf: x.pdf, name: x.name } : { url: x.url, name: x.name }])), [items]);
}

/** A labelled group of settings in a tool's side panel. */
export function Section({ title, children, aside }: { title: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="pd-section">
      <div className="pd-section-head">
        <h3 className="fl-section-title">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
