/** Files the pack camera / picker can attach to an order. */
export function orderPhotoFiles(files: File[]): File[] {
  return files.filter((file) => {
    const type = String(file.type || '').toLowerCase();
    if (!type || type === 'application/octet-stream') return !!1;
    return type.startsWith('image/');
  });
}

export function orderPhotoSku(sku: string | null | undefined): string {
  const trimmed = String(sku || '').trim();
  if (!/^\d{4,8}$/.test(trimmed)) {
    throw new Error('This order has no SKU to attach photos to.');
  }
  return trimmed;
}
