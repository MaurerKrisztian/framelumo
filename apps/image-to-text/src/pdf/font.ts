/**
 * A TrueType font without glyphs, for the invisible text of searchable PDFs (as OCR tools use):
 * every character is drawn with the same empty glyph half an em wide, and the PDF says which
 * character each one is, so any language can be selected, searched and copied. Built in code
 * (about 600 bytes) rather than shipped as a file.
 */

const TAGS = ['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post'] as const;
type Tag = (typeof TAGS)[number];

class Writer {
  private bytes: number[] = [];
  u8(v: number) {
    this.bytes.push(v & 0xff);
    return this;
  }
  u16(v: number) {
    return this.u8(v >> 8).u8(v);
  }
  u32(v: number) {
    return this.u16(v >>> 16).u16(v);
  }
  i16(v: number) {
    return this.u16(v < 0 ? v + 0x10000 : v);
  }
  tag(s: string) {
    for (const c of s) this.u8(c.charCodeAt(0));
    return this;
  }
  zeros(n: number) {
    for (let i = 0; i < n; i++) this.u8(0);
    return this;
  }
  get length() {
    return this.bytes.length;
  }
  done(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

/** Sum of the big-endian 32-bit words of a table (padded with zeros). */
function checksum(b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < b.length; i += 4) sum = (sum + (((b[i] << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)) >>> 0)) >>> 0;
  return sum;
}

export const FONT_NAME = 'GlyphLessFont';
/** Units per em, and each glyph's advance. */
const EM = 1000;
export const GLYPH_WIDTH = 500;
/** Seconds from 1904 (TrueType's epoch) to 2026. */
const STAMP = (Date.UTC(2026, 0, 1) - Date.UTC(1904, 0, 1)) / 1000;

function tables(): Record<Tag, Uint8Array> {
  const head = new Writer()
    .u32(0x00010000) // version
    .u32(0x00010000) // fontRevision
    .u32(0) // checkSumAdjustment, set once the font is assembled
    .u32(0x5f0f3cf5) // magicNumber
    .u16(0x000b) // flags: baseline at 0, left side bearing at 0, integer scaling
    .u16(EM)
    .u32(0)
    .u32(STAMP) // created
    .u32(0)
    .u32(STAMP) // modified
    .i16(0) // xMin
    .i16(0) // yMin
    .i16(GLYPH_WIDTH) // xMax
    .i16(EM) // yMax
    .u16(0) // macStyle
    .u16(3) // lowestRecPPEM
    .i16(2) // fontDirectionHint
    .i16(0) // indexToLocFormat: short offsets
    .i16(0); // glyphDataFormat

  const hhea = new Writer()
    .u32(0x00010000)
    .i16(EM) // ascender
    .i16(0) // descender
    .i16(0) // lineGap
    .u16(GLYPH_WIDTH) // advanceWidthMax
    .i16(0) // minLeftSideBearing
    .i16(0) // minRightSideBearing
    .i16(GLYPH_WIDTH) // xMaxExtent
    .i16(1) // caretSlopeRise
    .i16(0) // caretSlopeRun
    .i16(0) // caretOffset
    .zeros(8)
    .i16(0) // metricDataFormat
    .u16(2); // numberOfHMetrics

  const maxp = new Writer()
    .u32(0x00010000)
    .u16(2) // numGlyphs: .notdef and the blank glyph
    .zeros(4 * 2) // maxPoints, maxContours, maxCompositePoints, maxCompositeContours
    .u16(2) // maxZones
    .zeros(8 * 2); // the rest

  const hmtx = new Writer().u16(GLYPH_WIDTH).i16(0).u16(GLYPH_WIDTH).i16(0);
  // Both glyphs are empty: their outlines take no bytes.
  const loca = new Writer().u16(0).u16(0).u16(0);
  const glyf = new Writer().zeros(4);

  // A cmap with only the closing segment: no character maps to a glyph by code (the PDF picks glyphs).
  const cmap = new Writer()
    .u16(0) // version
    .u16(1) // numTables
    .u16(3) // Windows
    .u16(1) // Unicode BMP
    .u32(12) // offset of the subtable
    .u16(4) // format 4
    .u16(24) // length
    .u16(0) // language
    .u16(2) // segCountX2
    .u16(2) // searchRange
    .u16(0) // entrySelector
    .u16(0) // rangeShift
    .u16(0xffff) // endCode
    .u16(0) // reservedPad
    .u16(0xffff) // startCode
    .i16(1) // idDelta
    .u16(0); // idRangeOffset

  const names: [number, string][] = [
    [1, FONT_NAME],
    [2, 'Regular'],
    [4, FONT_NAME],
    [6, FONT_NAME],
  ];
  const strings = names.map(([, s]) => s);
  const name = new Writer().u16(0).u16(names.length).u16(6 + 12 * names.length);
  let offset = 0;
  for (const [id, s] of names) {
    name.u16(3).u16(1).u16(0x409).u16(id).u16(s.length * 2).u16(offset);
    offset += s.length * 2;
  }
  for (const s of strings) for (const c of s) name.u16(c.charCodeAt(0));

  const os2 = new Writer()
    .u16(4) // version
    .i16(GLYPH_WIDTH) // xAvgCharWidth
    .u16(400) // usWeightClass
    .u16(5) // usWidthClass
    .u16(0) // fsType: installable embedding
    .zeros(8 * 2) // sub- and superscript sizes and offsets
    .i16(50) // yStrikeoutSize
    .i16(300) // yStrikeoutPosition
    .i16(0) // sFamilyClass
    .zeros(10) // panose
    .zeros(16) // ulUnicodeRange1–4
    .tag('NONE') // achVendID
    .u16(0x40) // fsSelection: regular
    .u16(0x20) // usFirstCharIndex
    .u16(0xffff) // usLastCharIndex
    .i16(EM) // sTypoAscender
    .i16(0) // sTypoDescender
    .i16(0) // sTypoLineGap
    .u16(EM) // usWinAscent
    .u16(0) // usWinDescent
    .u32(1) // ulCodePageRange1: Latin 1
    .u32(0) // ulCodePageRange2
    .i16(500) // sxHeight
    .i16(EM) // sCapHeight
    .u16(0) // usDefaultChar
    .u16(0x20) // usBreakChar
    .u16(1); // usMaxContext

  const post = new Writer()
    .u32(0x00030000) // version 3: no glyph names
    .u32(0) // italicAngle
    .i16(-100) // underlinePosition
    .i16(50) // underlineThickness
    .u32(1) // isFixedPitch
    .zeros(16);

  return { 'OS/2': os2.done(), cmap: cmap.done(), glyf: glyf.done(), head: head.done(), hhea: hhea.done(), hmtx: hmtx.done(), loca: loca.done(), maxp: maxp.done(), name: name.done(), post: post.done() };
}

let cached: Uint8Array | null = null;

/** The font file (TrueType). */
export function glyphlessFont(): Uint8Array {
  if (cached) return cached;
  const t = tables();
  const n = TAGS.length;
  const pow = 2 ** Math.floor(Math.log2(n));
  const dir = new Writer()
    .u32(0x00010000)
    .u16(n)
    .u16(pow * 16) // searchRange
    .u16(Math.log2(pow)) // entrySelector
    .u16(n * 16 - pow * 16); // rangeShift
  let offset = 12 + 16 * n;
  const placed: { data: Uint8Array; offset: number }[] = [];
  for (const tag of TAGS) {
    const data = t[tag];
    dir.tag(tag).u32(checksum(data)).u32(offset).u32(data.length);
    placed.push({ data, offset });
    offset += (data.length + 3) & ~3;
  }
  const out = new Uint8Array(offset);
  out.set(dir.done(), 0);
  for (const p of placed) out.set(p.data, p.offset);
  // head.checkSumAdjustment makes the whole font sum to 0xB1B0AFBA.
  const headAt = placed[TAGS.indexOf('head')].offset;
  const adjust = (0xb1b0afba - checksum(out)) >>> 0;
  new DataView(out.buffer).setUint32(headAt + 8, adjust);
  cached = out;
  return out;
}
