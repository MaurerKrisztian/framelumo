import { describe, expect, it } from 'vitest';
import { fileKind, filterMedia, handoffActions, TOOL_ACTIONS, TOOL_TITLES } from './tools';

describe('fileKind', () => {
  it('knows PDFs by type or by name', () => {
    expect(fileKind({ type: 'application/pdf', name: 'scan' })).toBe('pdf');
    expect(fileKind({ type: '', name: 'Invoice 2024.PDF' })).toBe('pdf');
    expect(fileKind({ type: 'application/octet-stream', name: 'contract.pdf' })).toBe('pdf');
  });

  it('keeps media kinds and rejects other files', () => {
    expect(fileKind({ type: 'image/png', name: 'a.pdf.png' })).toBe('image');
    expect(fileKind({ type: '', name: 'clip.mov' })).toBe('video');
    expect(fileKind({ type: '', name: 'notes.docx' })).toBeNull();
  });

  it('filters PDFs like any other kind', () => {
    const files = [{ type: 'application/pdf', name: 'a.pdf' }, { type: 'image/jpeg', name: 'b.jpg' }];
    expect(filterMedia(files, ['pdf']).map((f) => f.name)).toEqual(['a.pdf']);
  });
});

describe('PDF hand-offs', () => {
  it('offers the PDF tools for a PDF, main tools first', () => {
    const actions = handoffActions('pdf');
    expect(actions.length).toBeGreaterThan(5);
    expect(actions.every((a) => a.accepts.includes('pdf'))).toBe(true);
    const firstQuick = actions.findIndex((a) => a.group === 'quick');
    expect(actions.slice(firstQuick).every((a) => a.group === 'quick')).toBe(true);
  });

  it('offers "Make a PDF" for pictures', () => {
    expect(handoffActions('image').some((a) => a.slug === 'pdf/image-to-pdf')).toBe(true);
  });

  it('has a title for every tool an action opens', () => {
    for (const a of TOOL_ACTIONS) expect(TOOL_TITLES[a.slug], a.slug).toBeTruthy();
  });
});
