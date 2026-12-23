import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PDFDocument, degrees, rgb, StandardFonts } from 'pdf-lib';
import bwipjs from 'bwip-js';
import sharp from 'sharp';
// @ts-expect-error plain JavaScript decoder, used only to prove the barcode still scans
import { decodeTrackingBarcodes } from '../../../netlify/lib/tracking-barcode.mjs';
import { LABEL_H, LABEL_W, LETTER_H, LETTER_W, SAFE_MARGIN, buildLabelPdf } from './labelSheet.ts';

const TRACK = '9400108106244728534798';
const OUT = tmpdir();

async function scan(png: Buffer) {
  const trimmed = await sharp(png).trim({ threshold: 15 }).png().toBuffer();
  return decodeTrackingBarcodes(trimmed);
}

async function barcodePng() {
  return bwipjs.toBuffer({ bcid: 'code128', text: TRACK, scale: 3, height: 12, includetext: true });
}

function mul(m: number[], n: number[]) {
  const [a, b, c, d, e, f] = m;
  const [a2, b2, c2, d2, e2, f2] = n;
  return [a * a2 + c * b2, b * a2 + d * b2, a * c2 + c * d2, b * c2 + d * d2, a * e2 + c * f2 + e, b * e2 + d * f2 + f];
}

async function renderPng(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const page = await doc.getPage(1);
  const scale = 2;
  const pageW = page.view[2] - page.view[0];
  const pageH = page.view[3] - page.view[1];
  const width = Math.round(pageW * scale);
  const height = Math.round(pageH * scale);
  const op = await page.getOperatorList();
  const OPS = pdfjs.OPS;
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const composites: { input: Buffer; left: number; top: number; dw: number; dh: number; ctm: number[] }[] = [];
  for (let i = 0; i < op.fnArray.length; i += 1) {
    const fn = op.fnArray[i];
    const args = op.argsArray[i] as unknown;
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm.slice());
      if (fn === OPS.paintFormXObjectBegin && Array.isArray(args)) {
        const matrix = (args as unknown[])[0];
        if (Array.isArray(matrix) && matrix.length >= 6) ctm = mul(ctm, matrix as number[]);
      }
    } else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform && Array.isArray(args)) ctm = mul(ctm, args as number[]);
    else if (fn === OPS.paintImageXObject) {
      const name = Array.isArray(args) ? String(args[0]) : '';
      const img = await new Promise<Record<string, unknown>>((resolve) => page.objs.get(name, resolve));
      const iw = Number(img.width || 0);
      const ih = Number(img.height || 0);
      const data = img.data as Uint8Array | Uint8ClampedArray | undefined;
      if (!data || !iw || !ih) continue;
      const [a, b, c, d, e, f] = ctm;
      const pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const x0 = Math.min(...xs);
      const x1 = Math.max(...xs);
      const y0 = Math.min(...ys);
      const y1 = Math.max(...ys);
      const left = Math.max(0, Math.round(x0 * scale));
      const top = Math.max(0, Math.round((pageH - y1) * scale));
      const dw = Math.max(1, Math.round((x1 - x0) * scale));
      const dh = Math.max(1, Math.round((y1 - y0) * scale));
      const turns = ((Math.round(Math.atan2(b, a) * 180 / Math.PI / 90) * 90 % 360) + 360) % 360;
      const raw = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      const channels = raw.length >= iw * ih * 4 ? 4 : 3;
      const source = sharp(raw, { raw: { width: iw, height: ih, channels } });
      const pic = turns === 90 || turns === 270
        ? source.resize(dh, dw, { fit: 'fill' }).rotate(turns === 90 ? -90 : 90)
        : source.resize(dw, dh, { fit: 'fill' }).rotate(turns);
      const input = await pic.png().toBuffer();
      composites.push({ input, left, top, dw, dh, ctm: ctm.map((n) => Math.round(n * 100) / 100) });
    }
  }
  const png = await sharp({ create: { width, height, channels: 4, background: '#ffffff' } }).composite(composites).png().toBuffer();
  return { png, width, height, images: composites.map((c) => ({ left: c.left, top: c.top, dw: c.dw, dh: c.dh, ctm: c.ctm })) };
}

test('a letter page with a sideways corner label becomes an upright 4x6', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LETTER_W, LETTER_H]);
  const font = await src.embedFont(StandardFonts.HelveticaBold);
  const image = await src.embedPng(png);
  page.drawRectangle({ x: 306, y: 36, width: 270, height: 160, borderWidth: 1, color: rgb(1, 1, 1), borderColor: rgb(0, 0, 0) });
  page.drawText('USPS GROUND ADVANTAGE', { x: 430, y: 50, size: 11, font, rotate: degrees(90) });
  page.drawImage(image, { x: 360, y: 48, width: 150, height: 48, rotate: degrees(90) });
  const outBytes = await buildLabelPdf(await src.save(), 'label');
  const out = await PDFDocument.load(outBytes);
  const printed = out.getPages()[0];
  assert.equal(printed.getWidth(), LABEL_W);
  assert.equal(printed.getHeight(), LABEL_H);
  assert.equal(printed.getRotation().angle % 360, 0);
  const shot = await renderPng(outBytes);
  writeFileSync(`${OUT}/label-sideways-4x6.png`, shot.png);
  assert.equal(shot.width, LABEL_W * 2);
  assert.equal(shot.height, LABEL_H * 2);
  const decoded = await scan(shot.png);
  assert.equal(decoded[0]?.number, TRACK, JSON.stringify(shot.images));
  const mark = shot.images[0];
  assert.ok(mark.left >= 8 && mark.left + mark.dw <= shot.width - 8, JSON.stringify(mark));
  assert.ok(mark.top >= 8 && mark.top + mark.dh <= shot.height - 8, JSON.stringify(mark));
});

test('a full 4x6 label keeps the address instead of cropping to the barcode', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LABEL_W, LABEL_H]);
  const font = await src.embedFont(StandardFonts.Helvetica);
  const image = await src.embedPng(png);
  page.drawText('SHIP TO', { x: 24, y: 400, size: 12, font });
  page.drawText('RICE COOKER', { x: 24, y: 376, size: 14, font });
  page.drawText('123 MAIN ST', { x: 24, y: 352, size: 12, font });
  page.drawImage(image, { x: 24, y: 40, width: 240, height: 80 });
  const outBytes = await buildLabelPdf(await src.save(), 'label');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: outBytes.slice(), verbosity: 0 }).promise;
  const text = await doc.getPage(1).then((printed) => printed.getTextContent());
  const line = text.items.map((item) => ('str' in item ? item.str : '')).join(' ');
  assert.match(line, /RICE COOKER/);
  assert.match(line, /SHIP TO/);
  const shot = await renderPng(outBytes);
  const mark = shot.images[0];
  assert.ok(mark, 'barcode missing');
  assert.ok(mark.top > shot.height * 0.45, JSON.stringify(mark));
  assert.ok(mark.dh < shot.height * 0.4, JSON.stringify(mark));
});

test('a label already at 4x6 stays 4x6 and the barcode still scans', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LABEL_W, LABEL_H]);
  const image = await src.embedPng(png);
  page.drawImage(image, { x: 36, y: 80, width: 216, height: 70 });
  const outBytes = await buildLabelPdf(await src.save(), 'label');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LABEL_W);
  assert.equal(out.getPages()[0].getHeight(), LABEL_H);
  const shot = await renderPng(outBytes);
  writeFileSync(`${OUT}/label-native-4x6.png`, shot.png);
  const decoded = await scan(shot.png);
  assert.equal(decoded[0]?.number, TRACK, JSON.stringify(shot.images));
  const mark = shot.images[0];
  assert.ok(mark.dw > 216 * 2, JSON.stringify(mark));
});

test('a 4x6 label drawn as one image keeps the whole label instead of the logo', async () => {
  const art = await sharp({
    create: { width: 800, height: 1200, channels: 3, background: '#ffffff' },
  }).composite([
    { input: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"><rect x="8" y="8" width="784" height="1184" fill="none" stroke="#000" stroke-width="8"/><text x="40" y="80" font-size="36" font-family="sans-serif">UPS GROUND</text><rect x="40" y="900" width="520" height="80" fill="#000"/></svg>'), top: 0, left: 0 },
  ]).png().toBuffer();
  const src = await PDFDocument.create();
  const page = src.addPage([LABEL_W, LABEL_H]);
  const image = await src.embedPng(art);
  page.drawImage(image, { x: 4, y: 4, width: LABEL_W - 8, height: LABEL_H - 8 });
  page.drawRectangle({ x: 250, y: 390, width: 28, height: 30, color: rgb(0, 0, 0) });
  const outBytes = await buildLabelPdf(await src.save(), 'letter');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LETTER_W);
  assert.equal(out.getPages()[0].getHeight(), LETTER_H);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: outBytes.slice(), verbosity: 0 }).promise;
  const printed = await doc.getPage(1);
  const op = await printed.getOperatorList();
  const OPS = pdfjs.OPS;
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  let widest = 0;
  let tallest = 0;
  for (let i = 0; i < op.fnArray.length; i += 1) {
    const fn = op.fnArray[i];
    const args = op.argsArray[i] as unknown;
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm.slice());
      if (fn === OPS.paintFormXObjectBegin && Array.isArray(args)) {
        const matrix = (args as unknown[])[0];
        if (Array.isArray(matrix) && matrix.length >= 6) ctm = mul(ctm, matrix as number[]);
      }
    } else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform && Array.isArray(args)) ctm = mul(ctm, args as number[]);
    else if (fn === OPS.paintImageXObject) {
      const w = Math.hypot(ctm[0], ctm[1]);
      const h = Math.hypot(ctm[2], ctm[3]);
      widest = Math.max(widest, w);
      tallest = Math.max(tallest, h);
    }
  }
  assert.ok(widest / 72 > 3.7, `image width ${ (widest / 72).toFixed(2) } in, logo crop`);
  assert.ok(tallest / 72 > 5.5, `image height ${ (tallest / 72).toFixed(2) } in, logo crop`);
  assert.ok(widest / 72 <= 4.05, `image width ${ (widest / 72).toFixed(2) } in`);
  assert.ok(tallest / 72 <= 6.05, `image height ${ (tallest / 72).toFixed(2) } in`);
});

test('a 4x6 label in the top-left of a letter page is cropped out at full size', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LETTER_W, LETTER_H]);
  const image = await src.embedPng(png);
  const top = LETTER_H - LABEL_H;
  page.drawRectangle({ x: 0, y: top, width: LABEL_W, height: LABEL_H, borderWidth: 1, color: rgb(1, 1, 1), borderColor: rgb(0, 0, 0) });
  page.drawImage(image, { x: 36, y: top + 80, width: 216, height: 70 });
  const outBytes = await buildLabelPdf(await src.save(), 'label');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LABEL_W);
  assert.equal(out.getPages()[0].getHeight(), LABEL_H);
  const shot = await renderPng(outBytes);
  writeFileSync(`${OUT}/label-top-left.png`, shot.png);
  const decoded = await scan(shot.png);
  assert.equal(decoded[0]?.number, TRACK, JSON.stringify(shot.images));
  const mark = shot.images[0];
  assert.ok(mark.left + mark.dw <= shot.width, JSON.stringify(mark));
  assert.ok(mark.dw > 180 * 2, JSON.stringify(mark));
});

test('letter paper keeps a true-size 4x6 label at the top-left', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LABEL_W, LABEL_H]);
  const image = await src.embedPng(png);
  page.drawImage(image, { x: 36, y: 80, width: 216, height: 70 });
  const outBytes = await buildLabelPdf(await src.save(), 'letter');
  const out = await PDFDocument.load(outBytes);
  const printed = out.getPages()[0];
  assert.equal(printed.getWidth(), LETTER_W);
  assert.equal(printed.getHeight(), LETTER_H);
  const shot = await renderPng(outBytes);
  writeFileSync(`${OUT}/label-letter.png`, shot.png);
  assert.equal(shot.width, LETTER_W * 2);
  assert.equal(shot.height, LETTER_H * 2);
  const decoded = await scan(shot.png);
  assert.equal(decoded[0]?.number, TRACK, JSON.stringify(shot.images));
  const mark = shot.images[0];
  assert.ok(mark.left < 80, JSON.stringify(mark));
  assert.ok(mark.top < LABEL_H * 2, JSON.stringify(mark));
  assert.ok(mark.top + mark.dh < LABEL_H * 2, JSON.stringify(mark));
});

test('a sideways barcode on a 4x6 page is turned upright', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LABEL_W, LABEL_H]);
  const image = await src.embedPng(png);
  page.drawImage(image, { x: 160, y: 40, width: 200, height: 64, rotate: degrees(90) });
  const outBytes = await buildLabelPdf(await src.save(), 'label');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LABEL_W);
  assert.equal(out.getPages()[0].getHeight(), LABEL_H);
  const shot = await renderPng(outBytes);
  writeFileSync(`${OUT}/label-rotated.png`, shot.png);
  const decoded = await scan(shot.png);
  assert.equal(decoded[0]?.number, TRACK, JSON.stringify(shot.images));
  const mark = shot.images[0];
  assert.ok(mark.dw > mark.dh, JSON.stringify(mark));
  assert.ok(mark.left >= 0 && mark.left + mark.dw <= shot.width, JSON.stringify(mark));
  assert.ok(mark.top >= 0 && mark.top + mark.dh <= shot.height, JSON.stringify(mark));
});

test('a wide label is fitted inside 4x6 without a letter page', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LETTER_W, LETTER_H]);
  const font = await src.embedFont(StandardFonts.Helvetica);
  const image = await src.embedPng(png);
  page.drawRectangle({ x: 40, y: 400, width: 360, height: 120, borderWidth: 2, borderColor: rgb(0, 0, 0) });
  page.drawText('WIDE LABEL', { x: 50, y: 490, size: 18, font });
  page.drawImage(image, { x: 50, y: 410, width: 200, height: 60 });
  const outBytes = await buildLabelPdf(await src.save(), 'label');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LABEL_W);
  assert.equal(out.getPages()[0].getHeight(), LABEL_H);
  const shot = await renderPng(outBytes);
  writeFileSync(`${OUT}/label-wide.png`, shot.png);
  const decoded = await scan(shot.png);
  assert.equal(decoded[0]?.number, TRACK, JSON.stringify(shot.images));
  const mark = shot.images[0];
  assert.ok(mark.left >= 0 && mark.left + mark.dw <= shot.width, JSON.stringify(mark));
  assert.ok(mark.top >= 0 && mark.top + mark.dh <= shot.height, JSON.stringify(mark));
  assert.ok(mark.dh < shot.height / 2, JSON.stringify(mark));
});

const DPI = 144;

async function inkInches(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const page = await doc.getPage(1);
  const pageW = page.view[2] - page.view[0];
  const pageH = page.view[3] - page.view[1];
  const width = Math.round(pageW * DPI / 72);
  const height = Math.round(pageH * DPI / 72);
  const buf = Buffer.alloc(width * height * 4, 255);
  const op = await page.getOperatorList();
  const OPS = pdfjs.OPS;
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  const paint = (x0: number, y0: number, x1: number, y1: number) => {
    if (Math.abs(x1 - x0) * Math.abs(y1 - y0) > pageW * pageH * 0.9) return;
    const left = Math.max(0, Math.floor(Math.min(x0, x1) * DPI / 72));
    const right = Math.min(width, Math.ceil(Math.max(x0, x1) * DPI / 72));
    const top = Math.max(0, Math.floor((pageH - Math.max(y0, y1)) * DPI / 72));
    const bottom = Math.min(height, Math.ceil((pageH - Math.min(y0, y1)) * DPI / 72));
    for (let y = top; y < bottom; y += 1) buf.fill(0, (y * width + left) * 4, (y * width + right) * 4);
  };
  for (let i = 0; i < op.fnArray.length; i += 1) {
    const fn = op.fnArray[i];
    const args = op.argsArray[i] as unknown;
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm.slice());
      if (fn === OPS.paintFormXObjectBegin && Array.isArray(args)) {
        const matrix = (args as unknown[])[0];
        if (Array.isArray(matrix) && matrix.length >= 6) ctm = mul(ctm, matrix as number[]);
      }
    } else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform && Array.isArray(args)) ctm = mul(ctm, args as number[]);
    else if (fn === OPS.constructPath && Array.isArray(args)) {
      const minMax = (args as unknown[])[2];
      if (Array.isArray(minMax) && minMax.length >= 4) {
        const corners = [[minMax[0], minMax[1]], [minMax[2], minMax[3]]].map(([x, y]) => {
          const px = ctm[0] * Number(x) + ctm[2] * Number(y) + ctm[4];
          const py = ctm[1] * Number(x) + ctm[3] * Number(y) + ctm[5];
          return [px, py];
        });
        paint(corners[0][0], corners[0][1], corners[1][0], corners[1][1]);
      }
    } else if (fn === OPS.paintImageXObject) {
      const pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
      paint(Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1])));
    }
  }
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  for (let p = 0; p < width * height; p += 1) {
    if (buf[p * 4] < 250) {
      const x = p % width;
      const y = Math.floor(p / width);
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  const png = await sharp(buf, { raw: { width, height, channels: 4 } }).png().toBuffer();
  return {
    png,
    leftIn: minX / DPI,
    topIn: minY / DPI,
    widthIn: (maxX - minX + 1) / DPI,
    heightIn: (maxY - minY + 1) / DPI,
  };
}

function closeTo(actual: number, expected: number, label: string) {
  assert.ok(Math.abs(actual - expected) / expected < 0.03, `${label}: measured ${actual.toFixed(3)} in, target ${expected.toFixed(3)} in`);
}

async function ebayCornerLabel() {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LETTER_W, LETTER_H]);
  const font = await src.embedFont(StandardFonts.HelveticaBold);
  const image = await src.embedPng(png);
  const frameW = 230;
  const frameH = 230 / 0.77;
  page.drawRectangle({ x: 300, y: 40, width: frameW, height: frameH, borderWidth: 3, color: rgb(1, 1, 1), borderColor: rgb(0, 0, 0) });
  page.drawText('G', { x: 312, y: 40 + frameH - 36, size: 22, font });
  page.drawText('USPS GROUND ADVANTAGE', { x: 340, y: 40 + frameH - 32, size: 9, font });
  page.drawImage(image, { x: 318, y: 120, width: frameW - 40, height: 56 });
  page.drawRectangle({ x: 318, y: 58, width: 42, height: 42, color: rgb(0, 0, 0) });
  return src.save();
}

test('letter paper holds the label frame at 4x6 on the top-left of the sheet', async () => {
  const outBytes = await buildLabelPdf(await ebayCornerLabel(), 'letter');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LETTER_W);
  assert.equal(out.getPages()[0].getHeight(), LETTER_H);
  const ink = await inkInches(outBytes);
  writeFileSync(`${OUT}/label-quarter.png`, ink.png);
  closeTo(ink.widthIn, 4, '4x6 width');
  closeTo(ink.heightIn, 4 / 0.77, '4x6 height');
  assert.ok(ink.heightIn <= 6.05, `${ink.heightIn} taller than 6in`);
  assert.ok(ink.leftIn < 0.08, `letter left ${ink.leftIn.toFixed(3)}`);
  assert.ok(ink.topIn < 0.08, `letter top ${ink.topIn.toFixed(3)}`);
  console.log(`letter 4x6 ink ${ink.widthIn.toFixed(3)} x ${ink.heightIn.toFixed(3)} in at ${ink.leftIn.toFixed(3)}, ${ink.topIn.toFixed(3)}`);
  const shot = await renderPng(outBytes);
  writeFileSync(`${OUT}/label-quarter-art.png`, shot.png);
  const decoded = await scan(shot.png);
  assert.equal(decoded[0]?.number, TRACK);
});

test('a 4x6 printer page scales the same frame up to fill the label', async () => {
  const outBytes = await buildLabelPdf(await ebayCornerLabel(), 'label');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LABEL_W);
  assert.equal(out.getPages()[0].getHeight(), LABEL_H);
  const ink = await inkInches(outBytes);
  writeFileSync(`${OUT}/label-fill-4x6.png`, ink.png);
  const innerW = (LABEL_W - SAFE_MARGIN * 2) / 72;
  const innerH = (LABEL_H - SAFE_MARGIN * 2) / 72;
  closeTo(ink.widthIn, innerW, '4x6 width');
  closeTo(ink.heightIn, innerW / 0.77, '4x6 height');
  assert.ok(ink.heightIn < innerH * 1.03);
  assert.ok(Math.abs(ink.leftIn - SAFE_MARGIN / 72) < 0.05, `4x6 left ${ink.leftIn.toFixed(3)}`);
  assert.ok(Math.abs(ink.topIn - SAFE_MARGIN / 72) < 0.05, `4x6 top ${ink.topIn.toFixed(3)}`);
  console.log(`4x6 ink ${ink.widthIn.toFixed(3)} x ${ink.heightIn.toFixed(3)} in at ${ink.leftIn.toFixed(3)}, ${ink.topIn.toFixed(3)}`);
  const decoded = await scan(await renderPng(outBytes).then((shot) => shot.png));
  assert.equal(decoded[0]?.number, TRACK);
});

function onPage(ink: { leftIn: number; topIn: number; widthIn: number; heightIn: number }, pageW: number, pageH: number) {
  assert.ok(ink.leftIn >= -0.02, `left ${ink.leftIn}`);
  assert.ok(ink.topIn >= -0.02, `top ${ink.topIn}`);
  assert.ok(ink.leftIn + ink.widthIn <= pageW + 0.05, `right ${ink.leftIn + ink.widthIn}`);
  assert.ok(ink.topIn + ink.heightIn <= pageH + 0.05, `bottom ${ink.topIn + ink.heightIn}`);
}

test('a 4x6 label on letter paper stays 4x6 instead of shrinking to 3x5', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LABEL_W, LABEL_H]);
  const font = await src.embedFont(StandardFonts.Helvetica);
  const image = await src.embedPng(png);
  page.drawRectangle({ x: 8, y: 8, width: LABEL_W - 16, height: LABEL_H - 16, borderWidth: 2, borderColor: rgb(0, 0, 0) });
  page.drawText('SHIP TO', { x: 24, y: 400, size: 12, font });
  page.drawText('PURA MINI', { x: 24, y: 376, size: 14, font });
  page.drawImage(image, { x: 24, y: 40, width: 240, height: 70 });
  const outBytes = await buildLabelPdf(await src.save(), 'letter');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: outBytes.slice(), verbosity: 0 }).promise;
  const text = await doc.getPage(1).then((printed) => printed.getTextContent());
  const line = text.items.map((item) => ('str' in item ? item.str : '')).join(' ');
  assert.match(line, /PURA MINI/);
  assert.match(line, /SHIP TO/);
  const ink = await inkInches(outBytes);
  writeFileSync(`${OUT}/label-4x6-on-letter.png`, ink.png);
  onPage(ink, LETTER_W / 72, LETTER_H / 72);
  assert.ok(ink.widthIn > 3.7, `width ${ink.widthIn.toFixed(3)} still about 3in`);
  assert.ok(ink.heightIn > 5.5, `height ${ink.heightIn.toFixed(3)} still about 5in`);
  assert.ok(ink.leftIn < 0.2, `left ${ink.leftIn.toFixed(3)}`);
  assert.ok(ink.topIn < 0.2, `top ${ink.topIn.toFixed(3)}`);
  const decoded = await scan(await renderPng(outBytes).then((shot) => shot.png));
  assert.equal(decoded[0]?.number, TRACK);
});

test('a letter label keeps the address under the barcode instead of cutting it off', async () => {
  const png = await barcodePng();
  const src = await PDFDocument.create();
  const page = src.addPage([LETTER_W, LETTER_H]);
  const font = await src.embedFont(StandardFonts.HelveticaBold);
  const image = await src.embedPng(png);
  const top = LETTER_H - 36;
  page.drawImage(image, { x: 36, y: top - 80, width: 220, height: 64 });
  page.drawText('S', { x: 280, y: top - 70, size: 28, font });
  page.drawText('FEDEX TRACKING', { x: 36, y: top - 100, size: 10, font });
  page.drawText('JENNIFER HILL', { x: 36, y: top - 280, size: 14, font });
  page.drawText('5306 N POLAND', { x: 36, y: top - 302, size: 12, font });
  page.drawImage(image, { x: 36, y: top - 400, width: 240, height: 70 });
  const outBytes = await buildLabelPdf(await src.save(), 'letter');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: outBytes.slice(), verbosity: 0 }).promise;
  const text = await doc.getPage(1).then((printed) => printed.getTextContent());
  const line = text.items.map((item) => ('str' in item ? item.str : '')).join(' ');
  assert.match(line, /JENNIFER HILL/);
  assert.match(line, /5306 N POLAND/);
  assert.match(line, /FEDEX TRACKING/);
  const ink = await inkInches(outBytes);
  writeFileSync(`${OUT}/label-fedex-column.png`, ink.png);
  onPage(ink, LETTER_W / 72, LETTER_H / 72);
  assert.ok(ink.heightIn > 4.5, `cropped to ${ink.heightIn.toFixed(3)} in, address was cut off`);
  const shot = await renderPng(outBytes);
  assert.equal(shot.images.length, 2, 'one of the barcodes was cropped off');
  for (const mark of shot.images) {
    assert.ok(mark.left >= 0 && mark.left + mark.dw <= shot.width + 2, JSON.stringify(mark));
    assert.ok(mark.top >= 0 && mark.top + mark.dh <= shot.height + 2, JSON.stringify(mark));
  }
});

/** FedEx draws the mail-place barcode as stroked vertical hairlines under the 9622 line. */
async function fedexHairlineLetterLabel() {
  const src = await PDFDocument.create();
  const page = src.addPage([LETTER_W, LETTER_H]);
  const font = await src.embedFont(StandardFonts.HelveticaBold);
  page.drawRectangle({
    x: 36,
    y: 356,
    width: 280,
    height: 400,
    borderWidth: 2,
    borderColor: rgb(0, 0, 0),
  });
  page.drawText('FEDEX HOME DELIVERY', { x: 48, y: 720, size: 12, font });
  page.drawText('TRK# 3862 8763 1327', { x: 48, y: 490, size: 11, font });
  page.drawText('9622 0804 3 (000 000 0000) 0 00 3862 8763 1327', { x: 48, y: 430, size: 8, font });
  for (let i = 0; i < 40; i += 1) {
    const x = 48 + i * 5;
    page.drawLine({
      start: { x, y: 358 },
      end: { x, y: 420 },
      thickness: 0.75,
      color: rgb(0, 0, 0),
    });
  }
  return src.save();
}

async function hairlineFloor(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const page = await doc.getPage(1);
  const op = await page.getOperatorList();
  const OPS = pdfjs.OPS;
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  let minY = Infinity;
  let count = 0;
  for (let i = 0; i < op.fnArray.length; i += 1) {
    const fn = op.fnArray[i];
    const args = op.argsArray[i] as unknown;
    if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm.slice());
      if (fn === OPS.paintFormXObjectBegin && Array.isArray(args)) {
        const matrix = (args as unknown[])[0];
        if (Array.isArray(matrix) && matrix.length >= 6) ctm = mul(ctm, matrix as number[]);
      }
    } else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform && Array.isArray(args)) ctm = mul(ctm, args as number[]);
    else if (fn === OPS.constructPath && Array.isArray(args)) {
      const minMax = (args as unknown[])[2];
      if (Array.isArray(minMax) && minMax.length >= 4) {
        const corners = [[minMax[0], minMax[1]], [minMax[2], minMax[3]]].map(([x, y]) => {
          const px = ctm[0] * Number(x) + ctm[2] * Number(y) + ctm[4];
          const py = ctm[1] * Number(x) + ctm[3] * Number(y) + ctm[5];
          return [px, py];
        });
        const x0 = Math.min(corners[0][0], corners[1][0]);
        const x1 = Math.max(corners[0][0], corners[1][0]);
        const y0 = Math.min(corners[0][1], corners[1][1]);
        const y1 = Math.max(corners[0][1], corners[1][1]);
        const w = x1 - x0;
        const h = y1 - y0;
        if (w * h <= 4 && h > 8) {
          count += 1;
          minY = Math.min(minY, y0);
        }
      }
    }
  }
  return { count, minY };
}

test('FedEx mail-place hairline barcode is kept on the 4x6 print', async () => {
  const outBytes = await buildLabelPdf(await fedexHairlineLetterLabel(), 'label');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LABEL_W);
  assert.equal(out.getPages()[0].getHeight(), LABEL_H);
  const textDoc = await (await import('pdfjs-dist/legacy/build/pdf.mjs')).getDocument({ data: outBytes.slice(), verbosity: 0 }).promise;
  const line = (await (await textDoc.getPage(1)).getTextContent()).items
    .map((item) => ('str' in item ? item.str : ''))
    .join(' ');
  assert.match(line, /9622 0804/);
  assert.match(line, /FEDEX HOME DELIVERY/);
  const hair = await hairlineFloor(outBytes);
  assert.ok(hair.count >= 30, `mail-place bars missing: ${hair.count}`);
  // Bars must sit near the bottom of the 4x6, not get cropped above the 9622 line.
  assert.ok(hair.minY < SAFE_MARGIN + 36, `mail-place barcode floated too high: y=${hair.minY}`);
  console.log(`FedEx hairlines ${hair.count} down to y=${hair.minY.toFixed(2)}`);
});

test('FedEx mail-place hairline barcode stays on the 4x6 letter print', async () => {
  const outBytes = await buildLabelPdf(await fedexHairlineLetterLabel(), 'letter');
  const out = await PDFDocument.load(outBytes);
  assert.equal(out.getPages()[0].getWidth(), LETTER_W);
  assert.equal(out.getPages()[0].getHeight(), LETTER_H);
  const textDoc = await (await import('pdfjs-dist/legacy/build/pdf.mjs')).getDocument({ data: outBytes.slice(), verbosity: 0 }).promise;
  const line = (await (await textDoc.getPage(1)).getTextContent()).items
    .map((item) => ('str' in item ? item.str : ''))
    .join(' ');
  assert.match(line, /9622 0804/);
  assert.match(line, /FEDEX HOME DELIVERY/);
  const hair = await hairlineFloor(outBytes);
  assert.ok(hair.count >= 30, `mail-place bars missing: ${hair.count}`);
  const labelBottom = LETTER_H - LABEL_H;
  assert.ok(hair.minY > labelBottom - 2, `mail-place barcode dropped below the 4x6: y=${hair.minY}`);
  assert.ok(hair.minY < labelBottom + 40, `mail-place barcode floated too high: y=${hair.minY}`);
  const ink = await inkInches(outBytes);
  writeFileSync(`${OUT}/label-fedex-letter.png`, ink.png);
  assert.ok(ink.widthIn <= 4.05, `width ${ink.widthIn.toFixed(3)}`);
  assert.ok(ink.heightIn <= 6.05, `height ${ink.heightIn.toFixed(3)}`);
  assert.ok(ink.leftIn < 0.08, `left ${ink.leftIn.toFixed(3)}`);
  assert.ok(ink.topIn < 0.08, `top ${ink.topIn.toFixed(3)}`);
});
