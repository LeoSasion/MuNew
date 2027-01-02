type BrowserStore = {
  load(key: string): string | null;
  save(key: string, value: string): void;
};

// Both the old single-login blob and the per-world book can exist in
// one browser. Strip secrets before either shape reaches the account UI.
export function readAccountData(storage: BrowserStore, key: string): Record<string, unknown> | null {
  const raw = storage.load(key);
  if (!raw) return null;

  let changed = false;
  let data: unknown;
  try {
    data = JSON.parse(raw, (field, value) => {
      if (field !== 'password' || typeof value !== 'string') return value;
      changed = true;
      return undefined;
    });
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (changed) storage.save(key, JSON.stringify(data));
  return data as Record<string, unknown>;
}
