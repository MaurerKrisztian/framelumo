/** Filling in PDF forms (AcroForm): values by field name, then optionally flattened into the page. */
import { PDFCheckBox, PDFDropdown, PDFOptionList, PDFRadioGroup, PDFTextField, StandardFonts, type PDFDocument } from '@cantoo/pdf-lib';
import { canEncode, FontBox, type FontLoader } from './fonts';

export type FieldValue = string | boolean | string[];

export interface FillOptions {
  /** Fully qualified field name → value (text, checked, chosen option or options). */
  values: Record<string, FieldValue>;
  /** Turn the fields into ordinary page content (no longer editable). */
  flatten?: boolean;
}

/** Sets the values; returns the names of fields that couldn't take theirs. */
export async function fillForm(doc: PDFDocument, o: FillOptions, loadFont?: FontLoader): Promise<string[]> {
  const form = doc.getForm();
  const failed: string[] = [];
  let unicode = false;
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);
  for (const [name, value] of Object.entries(o.values)) {
    const field = form.getFieldMaybe(name);
    if (!field) {
      failed.push(name);
      continue;
    }
    try {
      if (field instanceof PDFTextField) {
        let text = Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? (value ? 'Yes' : '') : value;
        const max = field.getMaxLength();
        if (max !== undefined && text.length > max) text = text.slice(0, max);
        if (text) field.setText(text);
        else field.setText(undefined);
        if (text && !canEncode(helvetica, text)) unicode = true;
      } else if (field instanceof PDFCheckBox) {
        if (value === true || value === 'true' || value === 'on' || value === 'Yes') field.check();
        else field.uncheck();
      } else if (field instanceof PDFRadioGroup) {
        const v = Array.isArray(value) ? value[0] : String(value);
        if (v && v !== 'false') field.select(v);
        else field.clear();
      } else if (field instanceof PDFDropdown || field instanceof PDFOptionList) {
        const list = (Array.isArray(value) ? value : [String(value)]).filter((v) => v && v !== 'false');
        if (list.length) field.select(list);
        else field.clear();
      }
    } catch {
      failed.push(name);
    }
  }
  // New appearances, so every viewer shows the values (with a font that has their letters).
  const font = unicode && loadFont ? await new FontBox(doc, loadFont).trueType({ family: 'sans' }) : helvetica;
  try {
    form.updateFieldAppearances(font);
  } catch {
    // Fields pdf-lib can't draw: viewers draw them, as NeedAppearances asks.
  }
  if (o.flatten) form.flatten({ updateFieldAppearances: false });
  return failed;
}
