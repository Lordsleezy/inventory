/** Initials staff type when marking an order packaged. */
export function normalizePackagedInitials(raw: string | null | undefined): string | null {
  const value = String(raw || '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!value || value.length > 8) return null;
  return value;
}

export function packagedInitialsError(message: string | null | undefined): string {
  const text = String(message || '');
  if (text === 'packaged_initials_required') {
    return 'Enter your initials to confirm the item works and is ready to ship.';
  }
  if (text === 'pack_proof_required') {
    return 'Upload a pack photo of the unit before marking it packaged.';
  }
  if (text === 'weight_required') {
    return 'Verify the item weight before packaging.';
  }
  if (text === 'label_required') {
    return 'Add a shipping label before packaging.';
  }
  return text || 'Could not mark packaged.';
}
