/** The fillable fields of a PDF (AcroForm widgets), read with pdf.js, placed in view space. */
import { mapAtOnce } from '../engine/parallel';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { FieldValue } from '../engine/forms';
import type { Rect } from '../engine/space';

export interface FieldWidget {
  /** The widget's id (one field can have several widgets, e.g. radio buttons). */
  id: string;
  page: number;
  /** Fully qualified field name (what the PDF engine fills by). */
  name: string;
  kind: 'text' | 'checkbox' | 'radio' | 'choice' | 'signature';
  rect: Rect;
  readOnly: boolean;
  /** The value in the file. */
  value: FieldValue;
  /** Checkbox: its "on" value. Radio button: the value it stands for. */
  onValue?: string;
  multiline?: boolean;
  maxLen?: number;
  comb?: boolean;
  align?: 'left' | 'center' | 'right';
  /** Choice fields: what the engine selects by (the shown text) and what is shown. */
  options?: string[];
  multiple?: boolean;
  /** Text size in points (0: fit the box). */
  fontSize?: number;
}

const ALIGN = ['left', 'center', 'right'] as const;

interface WidgetData {
  annotationType: number;
  subtype?: string;
  id: string;
  rect: number[];
  fieldType?: string;
  fieldName?: string;
  fieldValue?: unknown;
  readOnly?: boolean;
  hidden?: boolean;
  multiLine?: boolean;
  comb?: boolean;
  maxLen?: number;
  textAlignment?: number;
  checkBox?: boolean;
  radioButton?: boolean;
  pushButton?: boolean;
  exportValue?: string;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  multiSelect?: boolean;
  defaultAppearanceData?: { fontSize?: number };
}

/** Every widget on every page (empty when the PDF has no form). */
export async function readFields(doc: PDFDocumentProxy): Promise<FieldWidget[]> {
  const pages = await pagesWithFields(doc);
  // Several pages at a time (each is a round trip to pdf.js's worker).
  return (await mapAtOnce(pages, 8, (i) => widgetsOn(doc, i))).flat();
}

/** The pages that hold form fields: none for most PDFs, so nothing has to be read. */
async function pagesWithFields(doc: PDFDocumentProxy): Promise<number[]> {
  const every = Array.from({ length: doc.numPages }, (_, i) => i);
  let objects: Map<string, object[]> | null;
  try {
    objects = await doc.getFieldObjects();
  } catch {
    return every;
  }
  if (!objects || !objects.size) return [];
  const pages = new Set<number>();
  for (const group of objects.values()) {
    for (const f of group as { page?: unknown; kidIds?: unknown }[]) {
      // A group of fields (radio buttons…) has no page of its own; its widgets are listed too.
      if (f.kidIds) continue;
      // A field pdf.js can't place: read every page to be sure.
      if (typeof f.page !== 'number' || f.page < 0 || f.page >= doc.numPages) return every;
      pages.add(f.page);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

async function widgetsOn(doc: PDFDocumentProxy, i: number): Promise<FieldWidget[]> {
  const out: FieldWidget[] = [];
  const page = await doc.getPage(i + 1);
  const vp = page.getViewport({ scale: 1 });
  const annots = (await page.getAnnotations({ intent: 'display' })) as WidgetData[];
  for (const a of annots) {
    if (a.subtype !== 'Widget' || !a.fieldName || a.hidden || a.pushButton) continue;
    const [x1, y1] = vp.convertToViewportPoint(a.rect[0], a.rect[1]) as number[];
    const [x2, y2] = vp.convertToViewportPoint(a.rect[2], a.rect[3]) as number[];
    const rect = { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
    if (rect.width < 2 || rect.height < 2) continue;
    const base = { id: a.id, page: i, name: a.fieldName, rect, readOnly: !!a.readOnly, fontSize: a.defaultAppearanceData?.fontSize ?? 0 };
    if (a.fieldType === 'Tx') {
      out.push({
        ...base,
        kind: 'text',
        value: typeof a.fieldValue === 'string' ? a.fieldValue : '',
        multiline: !!a.multiLine,
        maxLen: a.maxLen || undefined,
        comb: !!a.comb,
        align: ALIGN[a.textAlignment ?? 0] ?? 'left',
      });
    } else if (a.fieldType === 'Btn' && a.checkBox) {
      const on = a.exportValue ?? 'Yes';
      out.push({ ...base, kind: 'checkbox', onValue: on, value: a.fieldValue === on });
    } else if (a.fieldType === 'Btn' && a.radioButton) {
      out.push({ ...base, kind: 'radio', onValue: a.buttonValue ?? '', value: typeof a.fieldValue === 'string' && a.fieldValue !== 'Off' ? a.fieldValue : '' });
    } else if (a.fieldType === 'Ch') {
      const opts = a.options ?? [];
      const raw = Array.isArray(a.fieldValue) ? (a.fieldValue as string[]) : typeof a.fieldValue === 'string' ? [a.fieldValue] : [];
      // pdf-lib selects choices by their shown text.
      const shown = raw.map((v) => opts.find((o) => o.exportValue === v)?.displayValue ?? v);
      out.push({ ...base, kind: 'choice', options: opts.map((o) => o.displayValue ?? o.exportValue), multiple: !!a.multiSelect, value: a.multiSelect ? shown : (shown[0] ?? '') });
    } else if (a.fieldType === 'Sig') {
      out.push({ ...base, kind: 'signature', value: '' });
    }
  }
  page.cleanup();
  return out;
}

/** The value of each field as the file has it, by name. */
export function initialValues(fields: FieldWidget[]): Record<string, FieldValue> {
  const v: Record<string, FieldValue> = {};
  for (const f of fields) {
    if (f.kind === 'signature') continue;
    if (f.kind === 'radio') {
      if (!(f.name in v) || f.value) v[f.name] = f.value;
    } else if (f.kind === 'checkbox') v[f.name] = !!v[f.name] || (f.value as boolean);
    else v[f.name] = f.value;
  }
  return v;
}
