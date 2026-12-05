export interface ProviderEnablement {
  enabled: boolean;
  /**
   * Optional allow-list. Empty or undefined means "allow every model the
   * provider offers" — the catalog is the source of truth. A non-empty list
   * restricts the picker to exactly those ids.
   */
  models?: string[];
  /**
   * Optional hide-list. Any model id here is hidden from the picker regardless
   * of the allow-list, so a newly offered model always appears until the
   * member hides it (NIM-1486).
   */
  hiddenModels?: string[];
}

export interface FilterableModel {
  id: string;
  provider: string;
}

/** Single gate deciding whether a catalog model reaches the picker. */
export function isModelEnabled(
  model: FilterableModel,
  entry: ProviderEnablement | undefined,
): boolean {
  if (!entry?.enabled) return false;
  // Denylist wins: a hidden id is never shown, even if it's also allow-listed.
  if (entry.hiddenModels && entry.hiddenModels.includes(model.id)) return false;
  const list = entry.models;
  if (list && list.length > 0) return list.includes(model.id);
  // Empty/undefined allow-list => allow all models for this provider.
  return true;
}
