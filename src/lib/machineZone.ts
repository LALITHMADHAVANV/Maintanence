/**
 * Return the machine's saved zone without forcing hardcoded names.
 * If an older import overwrote `zone` to PEACOCK while `area` still holds the
 * uploaded zone (e.g. CAUVERY), restore `area` so existing rows display correctly
 * without requiring delete & re-upload.
 */
export function resolveMachineZone(
  machine: { unit?: string; zone?: string; area?: string; company?: string; companySlug?: string },
  _tenant?: string
): string | undefined {
  void _tenant;
  const rawZone = machine.zone?.trim();
  const rawArea = machine.area?.trim();
  if (
    rawZone?.toUpperCase() === 'PEACOCK' &&
    rawArea &&
    rawArea.toUpperCase() !== 'PEACOCK' &&
    rawArea.toUpperCase() !== 'NETHAJI'
  ) {
    return rawArea;
  }
  return rawZone || rawArea || undefined;
}

/** Keep staff location fields exactly as provided without forcing hardcoded zone names. */
export function normalizeStaffLocation<
  T extends { unit?: string; zone?: string; zones?: string[]; lines?: string[]; company?: string; companySlug?: string }
>(profile: T, _tenant?: string): T & { zones?: string[]; lines?: string[] } {
  void _tenant;
  return profile;
}

/** Preserve machine location fields exactly as uploaded/entered. */
export function normalizeMachineLocation<
  T extends { unit?: string; zone?: string; currentLine?: string; area?: string; location?: string; company?: string; companySlug?: string }
>(machine: T, _tenant?: string): T {
  void _tenant;
  const zone = resolveMachineZone(machine);
  return {
    ...machine,
    ...(zone !== undefined ? { zone } : {}),
  };
}
