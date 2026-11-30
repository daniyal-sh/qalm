import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { PDFArray, PDFDict, PDFDocument, PDFName, decodePDFRawStream, rgb, type PDFPage, type PDFRawStream } from 'pdf-lib';
import { Notebook, Page, exportPdf, packQalm, renderPageSvg, unpackQalm } from '../src';
import { figtreeBytes } from '../src/export/pdf';
import { newNotebook, pts, stroke } from './helpers';

declare const atob: (s: string) => string;
declare const process: { getBuiltinModule(m: 'node:fs'): { readFileSync(path: string): Uint8Array } };
const bytesOf = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const PNG_1PX = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
);

async function sourcePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 2; i++) doc.addPage([612, 792]).drawRectangle({ x: 50, y: 50, width: 100, height: 100, color: rgb(1, 0, 0) });
  return doc.save();
}

function fill(page: Page) {
  page.addItem(stroke('s1', 50, 100, 150, 120));
  page.addItem(stroke('hl', 40, 100, 160, 120, { tool: 'highlighter', width: 12, color: '#fde68a' }));
  page.addItem({ id: 'sh', type: 'shape', kind: 'ellipse', pts: [[200, 200], [300, 260]], color: '#1d4ed8', width: 2 });
  page.addItem({ id: 'tx', type: 'text', x: 50, y: 300, w: 200, text: 'Area ∫ under the curve & more <words>', fontSize: 14, color: '#27272a' });
  page.addItem({ id: 'im', type: 'image', assetId: 'png1', x: 300, y: 300, w: 40, h: 40 });
  // Turned by the selection's rotate handle; a rotated ellipse is stored as its 4 box corners.
  page.addItem({ id: 'im2', type: 'image', assetId: 'png1', x: 400, y: 300, w: 40, h: 20, rot: Math.PI / 2 });
  page.addItem({ id: 'tx2', type: 'text', x: 400, y: 400, w: 100, text: 'turned', fontSize: 12, color: '#27272a', rot: -Math.PI / 6 });
  page.addItem({ id: 'el2', type: 'shape', kind: 'ellipse', pts: [[100, 500], [140, 540], [120, 560], [80, 520]], color: '#000', width: 2 });
}

describe('renderPageSvg', () => {
  it('draws paper and items in z-order', () => {
    const nb = newNotebook();
    const page = new Page(new Y.Doc());
    fill(page);
    const svg = renderPageSvg(nb.pages()[0]!, page, { assetUrl: (id) => `https://x/${id}` });
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 595 842"')).toBe(true);
    expect(svg).toContain('fill="#ffffff"');
    expect(svg).toContain('stroke="#d9dce3"');
    expect(svg).toContain('fill-opacity="0.45"');
    expect(svg).toContain('&amp;</tspan><tspan x="50" y="332.2">more &lt;words&gt;'); // escaped and wrapped
    expect(svg).toContain('href="https://x/png1"');
    expect(svg).toContain('transform="rotate(90 400 300)"');
    expect(svg).toContain('transform="rotate(-30 400 400)"');
    expect(svg.indexOf('fill="#27272a"')).toBeLessThan(svg.indexOf('fill="#fde68a"'));
    expect(renderPageSvg(nb.pages()[0]!, page, { paper: false })).not.toContain('#d9dce3');
  });
});

describe('exportPdf', () => {
  it('writes a PDF that pdf-lib loads, with the source PDF page as background', async () => {
    const nb = newNotebook();
    nb.addAsset({ id: 'pdf1', sha256: 'x', mime: 'application/pdf', name: 'hw.pdf', bytes: 1, pageCount: 2 });
    const pdfPage = nb.addPage({ size: { w: 612, h: 792 }, background: { kind: 'pdf', assetId: 'pdf1', pageIndex: 1 } });
    nb.addPage({ paper: 'dotted', paperColor: 'night' });
    const pages = new Map(nb.pages().map((p) => [p.id, new Page(new Y.Doc())]));
    fill(pages.get(nb.pages()[0]!.id)!);
    pages.get(pdfPage)!.addItem(stroke('p1', 60, 60, 200, 80));
    const assets: Record<string, Uint8Array> = { pdf1: await sourcePdf(), png1: PNG_1PX };
    const loads: string[] = [];
    const bytes = await exportPdf(
      nb,
      async (id) => pages.get(id)!,
      async (id) => {
        loads.push(id);
        return assets[id]!;
      },
    );
    const out = await PDFDocument.load(bytes);
    expect(out.getPageCount()).toBe(3);
    expect(out.getPage(0).getSize()).toEqual({ width: 595, height: 842 });
    expect(out.getPage(1).getSize()).toEqual({ width: 612, height: 792 });
    expect(loads.sort()).toEqual(['pdf1', 'png1']);
    expect(out.getTitle()).toBe('Calculus');
  });

  /** Path operators of a PDF page's content, as [operator, operands]. */
  const pathOps = (page: PDFPage): [string, number[]][] => {
    const c = page.node.Contents();
    const streams = c instanceof PDFArray ? c.asArray().map((r) => page.doc.context.lookup(r)) : [c];
    const text = streams.map((s) => Array.from(decodePDFRawStream(s as PDFRawStream).decode(), (c) => String.fromCharCode(c)).join('')).join('\n');
    const ops: [string, number[]][] = [];
    let nums: number[] = [];
    for (const tok of text.split(/\s+/)) {
      if (/^-?[\d.]+$/.test(tok)) nums.push(Number(tok));
      else if (tok) {
        if (/^[mlcvyh]$/.test(tok)) ops.push([tok, nums]);
        nums = [];
      }
    }
    return ops;
  };

  it('smooth quadratic chains (T), as ink outlines and maths glyphs use, draw as their exact curves', async () => {
    // pdf-lib 1.17.1 re-reflected each T's control point (chains fanned out into streaks) and drew quadratics as `v`.
    const doc = await PDFDocument.create();
    const page = doc.addPage([100, 100]);
    page.drawSvgPath('M0,0 Q10,10 20,0 T40,0 T60,0', { x: 0, y: 100, color: rgb(0, 0, 0), borderWidth: 0 });
    const out = await PDFDocument.load(await doc.save());
    const curves = pathOps(out.getPage(0)).filter(([op]) => op !== 'm' && op !== 'h');
    expect(curves.map(([op]) => op)).toEqual(['c', 'c', 'c']);
    // Controls 2/3 of the way to the quadratic's control: (10,10), then the reflections (30,-10) and (50,10).
    const expected = [
      [20 / 3, 20 / 3, 40 / 3, 20 / 3, 20, 0],
      [20 + 20 / 3, -20 / 3, 40 - 20 / 3, -20 / 3, 40, 0],
      [40 + 20 / 3, 20 / 3, 60 - 20 / 3, 20 / 3, 60, 0],
    ];
    curves.forEach(([, n], i) => n.forEach((v, j) => expect(v).toBeCloseTo(expected[i]![j]!, 2)));
  });

  it('ink stays on its stroke: no outline curve strays outside the stroke', async () => {
    const nb = newNotebook();
    const page = new Page(new Y.Doc());
    const ring: [number, number][] = Array.from({ length: 25 }, (_, i) => [300 + 60 * Math.cos(i / 4), 400 + 60 * Math.sin(i / 4)]);
    page.addItem(stroke('loop', 240, 340, 360, 460, { points: pts(...ring), width: 2.8 }));
    const out = await PDFDocument.load(await exportPdf(nb, async () => page, async () => new Uint8Array()));
    const curves = pathOps(out.getPage(0)).filter(([op]) => op === 'c' || op === 'v');
    expect(curves.length).toBeGreaterThan(50);
    expect(curves.every(([op]) => op === 'c')).toBe(true);
    for (const [, n] of curves) {
      for (let j = 0; j < n.length; j += 2) {
        // SVG coordinates (drawSvgPath flips y itself): within the ring's 60-unit radius, plus the pen's width.
        expect(Math.hypot(n[j]! - 300, n[j + 1]! - 400)).toBeLessThan(64);
      }
    }
  });

  /** BaseFont names of the fonts in a PDF. */
  const fontsOf = (doc: PDFDocument) =>
    doc.context
      .enumerateIndirectObjects()
      .map(([, o]) => o)
      .filter((o): o is PDFDict => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Font'))
      .map((d) => String(d.get(PDFName.of('BaseFont'))))
      .filter((n) => n !== 'undefined');

  it('text boxes use embedded Figtree, with the Symbol font for maths it lacks', async () => {
    const nb = newNotebook();
    const page = new Page(new Y.Doc());
    page.addItem({ id: 'tx', type: 'text', x: 50, y: 100, w: 300, text: 'Area ∫ √x π ≤ 2 中', fontSize: 14, color: '#27272a' });
    const bytes = await exportPdf(nb, async () => page, async () => new Uint8Array());
    expect(bytes.length).toBeLessThan(figtreeBytes().length / 2); // a subset, not the whole font
    const out = await PDFDocument.load(bytes);
    const fonts = fontsOf(out);
    expect(fonts.some((f) => f.startsWith('/Figtree-Regular'))).toBe(true);
    expect(fonts).toContain('/Symbol');
    expect(fonts).not.toContain('/Helvetica');
    // No text boxes: no fonts at all.
    const blank = await PDFDocument.load(await exportPdf(newNotebook(), async () => new Page(new Y.Doc()), async () => new Uint8Array()));
    expect(fontsOf(blank)).toEqual([]);
  });

  it('the embedded Figtree is the one the app draws text boxes with', () => {
    // Tests run from packages/core.
    const ttf = process.getBuiltinModule('node:fs').readFileSync('../../modules/qalm-ink/assets/fonts/Figtree-Regular.ttf');
    expect(figtreeBytes()).toEqual(new Uint8Array(ttf));
  });

  it('images PDF cannot hold go through toPng; ones that still fail are reported', async () => {
    const nb = newNotebook();
    const page = new Page(new Y.Doc());
    const webp = bytesOf('RIFF\0\0\0\0WEBPVP8 ');
    page.addItem({ id: 'a', type: 'image', assetId: 'webp1', x: 10, y: 10, w: 40, h: 40 });
    page.addItem({ id: 'b', type: 'image', assetId: 'heic1', x: 60, y: 10, w: 40, h: 40 });
    page.addItem({ id: 'c', type: 'image', assetId: 'heic1', x: 110, y: 10, w: 40, h: 40 });
    const assets: Record<string, Uint8Array> = { webp1: webp, heic1: bytesOf('\0\0\0\x18ftypheic') };
    const converted: string[] = [];
    const skipped: string[] = [];
    const bytes = await exportPdf(nb, async () => page, async (id) => assets[id]!, {
      toPng: async (b) => {
        converted.push(String.fromCharCode(...b.slice(8, 12)));
        if (b === webp) return PNG_1PX;
        throw new Error('cannot decode');
      },
      onSkippedImage: (id) => skipped.push(id),
    });
    expect(converted).toEqual(['WEBP', 'heic']);
    expect(skipped).toEqual(['heic1']); // once per asset
    const out = await PDFDocument.load(bytes);
    const xobjects = out.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict);
    expect(xobjects.keys()).toHaveLength(1);
    // Without a converter the WebP is left out too.
    const none: string[] = [];
    await exportPdf(nb, async () => page, async (id) => assets[id]!, { onSkippedImage: (id) => none.push(id) });
    expect(none).toEqual(['webp1', 'heic1']);
  });
});

describe('.qalm', () => {
  it('round-trips index, pages and assets', () => {
    const nb = newNotebook();
    const id2 = nb.addPage();
    const pages = new Map<string, Y.Doc>();
    for (const p of nb.pages()) {
      const page = new Page(new Y.Doc());
      page.addItem(stroke(`s-${p.id}`, 50, 100, 150, 120));
      page.setReading([`s-${p.id}`], 'hi', 'user');
      pages.set(p.id, page.doc);
    }
    const bytes = packQalm({ index: nb.doc, pages, assets: new Map([['png1', PNG_1PX]]) });
    const back = unpackQalm(bytes);
    const nb2 = new Notebook(back.index);
    expect(nb2.meta()).toEqual(nb.meta());
    expect(nb2.pages()).toEqual(nb.pages());
    expect([...back.pages.keys()].sort()).toEqual([...pages.keys()].sort());
    const p2 = new Page(back.pages.get(id2)!);
    expect(p2.items()).toEqual(new Page(pages.get(id2)!).items());
    expect(p2.readings()).toMatchObject([{ ids: [`s-${id2}`], text: 'hi', src: 'user' }]);
    expect(back.assets.get('png1')).toEqual(PNG_1PX);
    expect(() => unpackQalm(packQalm({ index: nb.doc, pages: new Map(), assets: new Map() }).slice(0, 10))).toThrow();
  });
});
