# PDF Tools

Every PDF tool in one place, running in the browser. Nothing is uploaded: files are read, changed
and saved on the device, and the tools keep working offline.

`/pdf/` is the hub: drop PDFs or pictures there and pick what to do with them, or open a tool
directly. Each tool has its own page and URL (so people searching for exactly that task find it),
but the pages are one app: links between tools switch in place, without reloading, and the open
files stay open from one tool to the next.

| Page | What it does | How |
| --- | --- | --- |
| `/pdf/merge-pdf/` | Combine PDFs and pictures, pick pages from each | Pages copied as they are (lossless) |
| `/pdf/split-pdf/` | One file per page, every N pages, chosen ranges or click where to cut | Lossless, several files as a ZIP |
| `/pdf/organize-pdf/` | Reorder (drag and drop), rotate, delete, duplicate, insert blank pages or other files | Lossless, with undo |
| `/pdf/rotate-pdf/` | Turn all or some pages | Page rotation changed, nothing re-rendered |
| `/pdf/delete-pdf-pages/`, `/pdf/extract-pdf-pages/` | Remove or keep pages (click or type ranges) | Lossless |
| `/pdf/edit-pdf/` | Change existing text, add text, pictures, shapes, arrows, drawings, highlights, white-out; fill in forms | Drawn into the page with pdf-lib; text in the PDF standard fonts, or embedded TrueType subsets for other letters |
| `/pdf/sign-pdf/` | Draw, type or upload a signature (and initials), place it, add the date | Signatures can be kept on the device (localStorage) |
| `/pdf/fill-pdf-form/` | Type into fields, tick boxes, pick options, optionally lock the answers | AcroForm fields filled (or flattened) |
| `/pdf/watermark-pdf/` | Text or picture, size, angle, opacity, position or tiled, in front or behind | Drawn into each page |
| `/pdf/add-page-numbers/` | 6 positions, 8 styles (1, Page 1 of 9, i, A…), first number, page range, mirrored margins | Drawn into each page |
| `/pdf/crop-pdf/` | Drag a crop box, or remove white margins automatically | Crop box changed (lossless) |
| `/pdf/redact-pdf/` | Find words, emails and phone numbers or draw boxes, then black (or white) them out | Redacted pages are replaced by pictures of themselves, so the hidden text is really gone |
| `/pdf/image-to-pdf/` | Pictures to a PDF: page size, orientation, margins, one file or one per picture | JPEG and PNG are embedded as they are; other formats are converted (PNG with transparency, else JPEG) |
| `/pdf/pdf-to-image/` | Pages as JPG, PNG or WebP at 72–600 DPI, or the pictures inside the PDF | pdf.js renders the pages; embedded JPEGs are copied without re-encoding |
| `/pdf/pdf-to-text/` | Read, copy or save the text | pdf.js text layer |
| `/pdf/compress-pdf/` | Three levels, several files at once; never makes a file bigger | Pictures scaled to the resolution the page needs and saved as JPEG, unused objects and leftovers removed, streams packed |
| `/pdf/protect-pdf/`, `/pdf/unlock-pdf/` | AES-256 password with printing, copying and editing permissions; remove a password you know | pdf-lib encryption |
| `/pdf/pdf-metadata/` | Title, author, subject, keywords, dates; wipe everything | Info dictionary and XMP |

How it works:

- [pdf.js](https://mozilla.github.io/pdf.js/) (Apache-2.0) shows the pages, reads text and form
  fields, and opens password-protected files. Its character maps, standard fonts and image
  decoders are served from this app under `pdfjs/` (copied by `vite.config.ts`), never from a CDN.
- Every change to a PDF runs in a worker (`src/engine/worker.ts`) with
  [@cantoo/pdf-lib](https://github.com/cantoo-scribe/pdf-lib) (MIT, a pdf-lib fork that can read
  and write encrypted files) and @cantoo/fontkit (MIT). `src/engine/` has no browser code apart
  from the worker, so it is tested in Node (`src/engine/engine.test.ts`).
- Positions in the editor, crop, redact and stamp tools are in "view space": points from the
  top-left of the page as shown, whatever the page's rotation and crop box
  (`src/engine/space.ts`). What lands in the file is what was on screen.
- Text the tools add uses three families matched in width to the PDF standard fonts: Liberation
  Sans (from pdf.js), Tinos and Cousine (Apache-2.0). Text in Western European letters uses the
  standard fonts (nothing embedded); anything else embeds a subset of the TrueType font. Typed
  signatures use Dancing Script, Great Vibes and Caveat (SIL OFL).
- Results can be downloaded, saved to My files (with the first page as the thumbnail) or sent
  to another tool ("Open in…"). The app also registers as a PDF handler and share target when it
  is installed, and exposes its tools to AI agents through WebMCP (`src/webmcp.ts`).

Why it's fast:

- A page loads only the shell (about 120 kB gzipped); each tool is its own chunk, fetched when
  the pointer reaches its link on the hub, and the four most used ones a few seconds after the
  page opens. pdf.js and the edit worker start in the background once the page has loaded and is
  idle, so the first file opens without waiting for them.
- One pdf.js worker is shared by every open file (pdf.js otherwise starts one per document).
- Page pictures are drawn in the order they are needed, at most three at a time: the pages on
  screen first, and pages scrolled past before their turn are dropped from the queue. They are
  saved as JPEG data URLs right away (`canvas.toBlob` waits for idle time, which a page that is
  drawing doesn't have), and grids of hundreds of pages skip layout and painting for cells off
  screen (`content-visibility`).
- Saving pages as pictures (PDF to Image, Redact) draws a few pages at once and encodes them in
  workers (`src/lib/encode.ts`), so encoding overlaps drawing.
- Compress re-encodes pictures on up to four helper workers at once (`src/engine/jpegPool.ts`).
- Searching and reading text (Redact, PDF to Text, form fields) reads eight pages at a time.

The pages (titles, descriptions, search snippets) are written once in `src/pages.json`.
`pnpm --filter @framelumo/pdf pages` writes the HTML page of each tool and `framelumo.pages` in
package.json from it; `src/pages.test.ts` fails when they are out of date.

```bash
pnpm dev:pdf   # http://localhost:5190 (the tools are at /merge-pdf/ etc.)
```
