export const legacyCaptionKeyId = "legacy";

export function readCaptionKeys(preferences) {
  const entries = Array.isArray(preferences.captionKeys)
    ? preferences.captionKeys
    : [{ id: legacyCaptionKeyId, value: preferences.captionKey }];
  const ids = new Set();
  const values = new Set();
  const keys = [];
  for (const entry of entries) {
    const id = entry?.id;
    const value = typeof entry?.value === "string" ? entry.value.trim() : "";
    if (typeof id !== "string" || !id || !value || ids.has(id) || values.has(value)) continue;
    ids.add(id);
    values.add(value);
    keys.push({ id, value });
  }
  return keys;
}
