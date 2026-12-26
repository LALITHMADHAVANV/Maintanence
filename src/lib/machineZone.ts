/** Return the machine's saved zone exactly as provided — never overwrite uploaded zones. */
export function resolveMachineZone(
  machine: { unit?: string; zone?: string; company?: string; companySlug?: string },
  _tenant?: string
): string | undefined {
  void _tenant;
  return machine.zone?.trim() || undefined;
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
