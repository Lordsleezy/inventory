import type { SupabaseClient } from '@supabase/supabase-js';
import { floorCloud } from '@floor/cloud';
import { buildLabelPdf, imageToLabelPdf, labelPaperName, type LabelPaper } from './labelSheet';
import { labelPrintKind, phonePrintAspect } from './labelPrintKind';

const PAPER_KEY = 'floor-label-paper';

/** Print always uses a letter sheet with the label held at 4×6. */
export const PRINT_PAPER: LabelPaper = 'letter';

export function cachedLabelPaper(): LabelPaper {
  try {
    return labelPaperName(localStorage.getItem(PAPER_KEY));
  } catch {
    return 'label';
  }
}

export function rememberLabelPaper(paper: LabelPaper) {
  try { localStorage.setItem(PAPER_KEY, paper); } catch { /* private mode */ }
}

export async function refreshLabelPaper(client: SupabaseClient): Promise<LabelPaper> {
  const { data, error } = await client.rpc('portal_label_paper');
  if (error) return cachedLabelPaper();
  const paper = labelPaperName(data);
  rememberLabelPaper(paper);
  return paper;
}

export async function saveLabelPaper(client: SupabaseClient, paper: LabelPaper): Promise<LabelPaper> {
  const { data, error } = await client.rpc('portal_set_label_paper', { p_paper: paper });
  if (error) throw new Error('Could not save the label paper.');
  const saved = labelPaperName(data || paper);
  rememberLabelPaper(saved);
  return saved;
}

function isPdf(bytes: Uint8Array, mime: string) {
  return mime.includes('pdf') || (bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
}

function isPng(bytes: Uint8Array, mime: string) {
  return mime.includes('png') || (bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50);
}

async function rasterToPng(bytes: Uint8Array, mime: string) {
  const blob = new Blob([bytes.slice()], { type: mime || 'image/png' });
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not read that label image.');
  ctx.drawImage(bitmap, 0, 0);
  const png = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((next) => (next ? resolve(next) : reject(new Error('Could not read that label image.'))), 'image/png');
  });
  return new Uint8Array(await png.arrayBuffer());
}

export async function labelFileToPrintPdf(input: Uint8Array | ArrayBuffer, mime = '', paper: LabelPaper = 'label'): Promise<Uint8Array> {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const type = mime.toLowerCase();
  if (isPdf(bytes, type)) return buildLabelPdf(bytes, paper);
  if (isPng(bytes, type)) return imageToLabelPdf(bytes, 'png', paper);
  if (type.includes('jpeg') || type.includes('jpg') || (bytes[0] === 0xff && bytes[1] === 0xd8)) return imageToLabelPdf(bytes, 'jpg', paper);
  return imageToLabelPdf(await rasterToPng(bytes, type), 'png', paper);
}

async function paperForPrint(_client?: SupabaseClient): Promise<LabelPaper> {
  return PRINT_PAPER;
}

export async function loadPrintableLabel(url: string, paper: LabelPaper = PRINT_PAPER) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('Could not load the label.');
  const mime = res.headers.get('content-type') || '';
  const bytes = new Uint8Array(await res.arrayBuffer());
  const pdf = await labelFileToPrintPdf(bytes, mime, paper);
  return new Blob([pdf.slice()], { type: 'application/pdf' });
}

const PRINT_ROOT_ID = 'floor-label-print';

function printStyle(width: number, height: number) {
  const wide = `${width}pt`;
  const tall = `${height}pt`;
  return `@page { size: ${wide} ${tall}; margin: 0; }
#${PRINT_ROOT_ID} { position: fixed; width: 0; height: 0; overflow: hidden; }
@media print {
  html, body { background: #fff !important; }
  body > *:not(#${PRINT_ROOT_ID}) { display: none !important; }
  #${PRINT_ROOT_ID} { display: block !important; position: static !important; width: auto !important; height: auto !important; overflow: visible !important; background: #fff !important; }
  #${PRINT_ROOT_ID} img { display: block; width: ${wide}; height: ${tall}; object-fit: contain; break-after: page; page-break-after: always; }
  #${PRINT_ROOT_ID} img:last-child { break-after: auto; page-break-after: auto; }
}`;
}

async function labelPngs(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const pngs: Blob[] = [];
  let width = 288;
  let height = 432;
  for (let i = 1; i <= doc.numPages; i += 1) {
    const page = await doc.getPage(i);
    const natural = page.getViewport({ scale: 1 });
    if (i === 1) {
      width = natural.width;
      height = natural.height;
    }
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not prepare the label.');
    await page.render({ canvasContext: ctx, viewport }).promise;
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not prepare the label.'))), 'image/png');
    });
    pngs.push(png);
  }
  if (!pngs.length) throw new Error('Could not prepare the label.');
  return { pngs, width, height };
}

let preparedPrintKey = '';

/** Draw the cut-down label on this page. Page size comes from the PDF, same as desktop. */
export async function preparePhoneLabelPrint(bytes: Uint8Array, key: string) {
  const { pngs, width, height } = await labelPngs(bytes);
  const urls = pngs.map((png) => URL.createObjectURL(png));
  document.getElementById(PRINT_ROOT_ID)?.remove();
  document.querySelector('style[data-floor-label-print]')?.remove();
  const style = document.createElement('style');
  style.setAttribute('data-floor-label-print', '');
  style.textContent = printStyle(width, height);
  const root = document.createElement('div');
  root.id = PRINT_ROOT_ID;
  const images = urls.map((url) => {
    const img = document.createElement('img');
    img.alt = 'Shipping label';
    img.src = url;
    root.appendChild(img);
    return img;
  });
  document.head.appendChild(style);
  document.body.appendChild(root);
  try {
    await Promise.all(images.map((img) => (typeof img.decode === 'function' ? img.decode() : Promise.resolve())));
  } catch {
    root.remove();
    style.remove();
    urls.forEach((url) => URL.revokeObjectURL(url));
    throw new Error('Could not prepare the label.');
  }
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    root.remove();
    style.remove();
    urls.forEach((url) => URL.revokeObjectURL(url));
    window.removeEventListener('afterprint', cleanup);
    if (preparedPrintKey === key) preparedPrintKey = '';
  };
  window.addEventListener('afterprint', cleanup);
  window.setTimeout(cleanup, 120_000);
  preparedPrintKey = key;
  root.dataset.printKey = key;
}

/** Must run in the tap itself. Phones drop the print sheet after an await. */
export function printPreparedPhoneLabel(key: string) {
  const root = document.getElementById(PRINT_ROOT_ID);
  if (!root || preparedPrintKey !== key || root.dataset.printKey !== key) return false;
  window.print();
  return true;
}

const PHONE_LABEL_VIEW_ID = 'floor-phone-label-view';

function phoneStorageUrl(signed: string) {
  const url = new URL(signed, location.origin);
  if (url.pathname.startsWith('/storage/v1/')) return `${location.origin}/api/sb${url.pathname}${url.search}`;
  return url.href;
}

async function phoneStoreId(sb: ReturnType<typeof floorCloud>) {
  const current = await sb.rpc('current_store_id');
  if (!current.error && current.data) return String(current.data);
  const portal = await sb.rpc('portal_store_id');
  if (!portal.error && portal.data) return String(portal.data);
  throw new Error('Could not find this store for printing.');
}

/** Put the label on this site so the store phone can open it outside the app that ignores printing. */
async function publishPhonePrintPage(pngs: Blob[], width: number, height: number, platform: 'ios' | 'android') {
  const sb = floorCloud();
  const storeId = await phoneStoreId(sb);
  const stamp = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}`;
  const srcs: string[] = [];
  for (let i = 0; i < pngs.length; i += 1) {
    const path = `${storeId}/print/${stamp}-${i + 1}.png`;
    const up = await sb.storage.from('order-labels').upload(path, pngs[i], { contentType: 'image/png', upsert: false });
    if (up.error) throw new Error(up.error.message || 'Could not save the label for printing.');
    const signed = await sb.storage.from('order-labels').createSignedUrl(path, 600);
    if (signed.error || !signed.data?.signedUrl) throw new Error(signed.error?.message || 'Could not open the saved label.');
    srcs.push(phoneStorageUrl(signed.data.signedUrl));
  }
  const params = new URLSearchParams();
  params.set('w', String(width));
  params.set('h', String(height));
  params.set('platform', platform);
  for (const src of srcs) params.append('src', src);
  return `${location.origin}/label-print.html?${params.toString()}`;
}

/** Store phones ignore a hidden print frame. Show the label full screen, then open the platform print page. */
export async function showPhoneLabel(bytes: Uint8Array) {
  const { pngs, width, height } = await labelPngs(bytes);
  document.getElementById(PHONE_LABEL_VIEW_ID)?.remove();
  const urls = pngs.map((png) => URL.createObjectURL(png));
  const kind = currentLabelPrintKind();
  const aspect = phonePrintAspect(kind);
  const platform = aspect?.platform === 'ios' ? 'ios' : 'android';
  const root = document.createElement('div');
  root.id = PHONE_LABEL_VIEW_ID;
  root.className = `floor-phone-label-view is-${platform}`;
  root.dataset.printPlatform = platform;
  const close = () => {
    root.remove();
    urls.forEach((url) => URL.revokeObjectURL(url));
  };
  const bar = document.createElement('div');
  bar.className = 'floor-phone-label-bar';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = 'Close';
  closeBtn.onclick = close;
  const hint = document.createElement('p');
  hint.className = 'floor-phone-label-hint';
  bar.appendChild(closeBtn);
  root.appendChild(bar);
  root.appendChild(hint);
  for (const url of urls) {
    const img = document.createElement('img');
    img.alt = 'Shipping label';
    img.src = url;
    root.appendChild(img);
  }
  document.body.appendChild(root);

  if (platform === 'ios') {
    const file = labelPdfFile(bytes);
    const printBtn = document.createElement('button');
    printBtn.type = 'button';
    printBtn.className = 'floor-phone-label-print';
    printBtn.textContent = 'Print';
    hint.textContent = 'Tap Print to open Share, then choose Print.';
    printBtn.onclick = () => {
      if (canShareLabelFile(file)) {
        void shareLabelFile(file).catch((error) => {
          if (shareWasCancelled(error)) return;
          window.print();
        });
        return;
      }
      window.print();
    };
    bar.appendChild(printBtn);
    void preparePhoneLabelPrint(bytes, 'ios-phone-label').catch(() => undefined);
    return;
  }

  const printLink = document.createElement('a');
  printLink.className = 'floor-phone-label-print';
  printLink.textContent = 'Preparing…';
  printLink.setAttribute('aria-disabled', 'true');
  bar.appendChild(printLink);
  hint.textContent = 'Preparing the label for printing.';
  try {
    printLink.href = await publishPhonePrintPage(pngs, width, height, 'android');
    printLink.target = '_blank';
    printLink.rel = 'noopener';
    printLink.textContent = 'Print';
    printLink.removeAttribute('aria-disabled');
    hint.textContent = 'Tap Print. The label opens for printing. Tap Print there and choose the printer.';
  } catch (error) {
    printLink.textContent = 'Print';
    hint.textContent = error instanceof Error ? error.message : 'Could not prepare the label for printing.';
  }
}

async function printOnAndroid(bytes: Uint8Array) {
  await showPhoneLabel(bytes);
}

export function labelPdfFile(bytes: Uint8Array, paper: LabelPaper = PRINT_PAPER) {
  const name = paper === 'letter' ? 'label-letter.pdf' : 'label-4x6.pdf';
  return new File([bytes.slice()], name, { type: 'application/pdf' });
}

export function canShareLabelFile(file: File) {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  const data = { files: [file], title: 'Shipping label' };
  try {
    return typeof navigator.canShare === 'function' ? navigator.canShare(data) : true;
  } catch {
    return false;
  }
}

/** Must run in the tap itself. iPhone and Android drop the share sheet after an await. */
export function shareLabelFile(file: File) {
  const data = { files: [file], title: 'Shipping label' };
  if (!canShareLabelFile(file)) return Promise.reject(new Error('share-unavailable'));
  return navigator.share(data).then(() => undefined);
}

export function currentLabelPrintKind() {
  return labelPrintKind(navigator.userAgent || '', navigator.maxTouchPoints || 0, navigator.platform || '');
}

export function phoneLabelPrint() {
  const kind = currentLabelPrintKind();
  return kind === 'ios' || kind === 'android';
}

export function shareWasCancelled(error: unknown) {
  return error instanceof Error && error.name === 'AbortError';
}

/** iPhone share must start in the tap. The sheet includes Print. */
export function shareWarmedLabel(file: File) {
  return shareLabelFile(file);
}

/** Open the PDF itself. The page is letter with a 4×6 label, so the printer does not scale it up. */
export async function printPdfBytes(
  bytes: Uint8Array,
  host?: { client?: SupabaseClient; paper?: LabelPaper },
) {
  const kind = currentLabelPrintKind();
  if (kind === 'ios' || kind === 'android') {
    await printOnAndroid(bytes);
    return;
  }
  const blob = new Blob([bytes.slice()], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const href = `${url}#zoom=100`;
  const frame = document.createElement('iframe');
  frame.title = 'Shipping label';
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.src = href;
  frame.onload = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch { /* the PDF is still open in the frame */ }
  };
  document.body.appendChild(frame);
  window.setTimeout(() => {
    frame.remove();
    URL.revokeObjectURL(url);
  }, 120_000);
}

export async function openShippingLabel(url: string, download = false, client?: SupabaseClient, preview?: Window | null) {
  const paper = await paperForPrint(client);
  const blob = await loadPrintableLabel(url, paper);
  if (download) {
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = href;
    a.download = 'label-letter.pdf';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
    return;
  }
  if (preview) {
    const href = URL.createObjectURL(blob);
    preview.location.href = `${href}#zoom=100`;
    window.setTimeout(() => URL.revokeObjectURL(href), 120_000);
    return;
  }
  await printPdfBytes(new Uint8Array(await blob.arrayBuffer()), { client, paper });
}
