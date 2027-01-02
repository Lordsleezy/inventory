/** Files the pack camera / picker can attach to an order. */
export function orderPhotoFiles(files: File[]): File[] {
  return files.filter((file) => {
    const type = String(file.type || '').toLowerCase();
    if (!type || type === 'application/octet-stream') return !!1;
    return type.startsWith('image/');
  });
}

export function orderVideoFiles(files: File[]): File[] {
  return files.filter((file) => {
    const type = String(file.type || '').toLowerCase();
    if (!type || type === 'application/octet-stream') {
      return /\.(mp4|webm|mov|m4v)$/i.test(file.name || '');
    }
    return type.startsWith('video/');
  });
}

export function orderPhotoSku(sku: string | null | undefined): string {
  const trimmed = String(sku || '').trim();
  if (!/^\d{4,8}(?:-\d{1,3})?$/.test(trimmed)) {
    throw new Error('This order has no SKU to attach photos to.');
  }
  return trimmed;
}

/**
 * Copy camera Files into fresh blobs before the <input> is cleared.
 * iOS Safari / installed PWAs often invalidate the original File after reset
 * or when the app resumes from the camera.
 */
export async function durableOrderPhotoFiles(list: FileList | File[] | null | undefined): Promise<File[]> {
  const raw = !list ? [] : Array.isArray(list) ? list : Array.from(list);
  const images = orderPhotoFiles(raw);
  const out: File[] = [];
  for (const file of images) {
    let buf: ArrayBuffer;
    try {
      buf = await file.arrayBuffer();
    } catch {
      continue;
    }
    if (buf.byteLength < 32) continue;
    const type = file.type && file.type.startsWith('image/') ? file.type : 'image/jpeg';
    const rawName = (file.name || '').trim();
    const hasExt = /\.[a-z0-9]{2,5}$/i.test(rawName);
    const name = (hasExt ? rawName : `order-photo-${Date.now()}.jpg`).replace(/[^a-zA-Z0-9._-]/g, '_') || 'order-photo.jpg';
    out.push(new File([buf], name, { type, lastModified: file.lastModified || Date.now() }));
  }
  return out;
}

export async function durableOrderVideoFiles(list: FileList | File[] | null | undefined): Promise<File[]> {
  const raw = !list ? [] : Array.isArray(list) ? list : Array.from(list);
  const videos = orderVideoFiles(raw);
  const out: File[] = [];
  for (const file of videos) {
    let buf: ArrayBuffer;
    try {
      buf = await file.arrayBuffer();
    } catch {
      continue;
    }
    if (buf.byteLength < 1024) continue;
    const type = file.type && file.type.startsWith('video/') ? file.type : 'video/mp4';
    const rawName = (file.name || '').trim();
    const hasExt = /\.(mp4|webm|mov|m4v)$/i.test(rawName);
    const ext = type.includes('webm') ? 'webm' : 'mp4';
    const name = (hasExt ? rawName : `order-video-${Date.now()}.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_') || `order-video.${ext}`;
    out.push(new File([buf], name, { type, lastModified: file.lastModified || Date.now() }));
  }
  return out;
}
