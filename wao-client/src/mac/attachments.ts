import { seconds, type Row } from "./sync";

// Sync replaces snapshots on commit. Never cache a mutable draft or the set of downloaded files.
const paths = new WeakMap<Row["value"], string[]>();
export function references(row: Row) {
  const cacheable = row.base?.version === row.value.version && !!row.value.version && !row.dirty;
  let links = cacheable ? paths.get(row.value) : undefined;
  if (!links) {
    links = [...new Set(JSON.stringify(row.value).match(
      /\/api\/(?:images\/[a-zA-Z0-9_-]+\/raw|files\/[a-zA-Z0-9_-]+\/download)/g,
    ) || [])];
    if (cacheable) paths.set(row.value, links);
  }
  const present = new Set(row.files.map((f) => f.path));
  return links.filter((path) => !present.has(path));
}

// One network read per path. Keep all currently authorized references for the local commit.
export function attachmentQueue(rows: Row[], pins: string[]) {
  const missing = new Map<string, string[]>();
  for (const row of rows) {
    if (
      row.deleted ||
      (row.deadline && row.deadline <= seconds()) ||
      !["doc", "note", "task", "project"].includes(row.value.kind)
    )
      continue;
    for (const path of references(row)) {
      if (
        !path.startsWith("/api/images/") &&
        !pins.includes(row.value.parent || row.value.id)
      )
        continue;
      const keys = missing.get(path) || [];
      keys.push(row.key);
      missing.set(path, keys);
    }
  }
  return missing;
}
