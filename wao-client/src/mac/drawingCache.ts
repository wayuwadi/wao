import type { DrawingEngine, Row } from "./sync";
import { normalizeDrawingEngine, seconds } from "./sync";
import type { DrawingFileSummary, DrawingFile, DrawingGroupIndex } from "../../../wao-web/src/types/drawingDirectory";

export type CachedDrawingFileSummary = DrawingFileSummary & { engine: DrawingEngine };
export type CachedDrawingFile = DrawingFile & { engine: DrawingEngine };

// The native sync snapshot includes the server revision. Never invent one for an editor.
export function drawingCache(rows: Row[], index?: DrawingGroupIndex) {
  const available = (r: Row) =>
    r.value.kind === "drawing" && !r.deleted && !r.blocked && !r.purge && !r.conflict &&
    (!r.deadline || r.deadline > seconds()) && Number.isSafeInteger(r.web?.revision) && r.web!.revision > 0;
  function summary(row: Row): CachedDrawingFileSummary {
    return {
      id: row.value.id,
      title: row.value.title,
      engine: normalizeDrawingEngine(row.web?.engine ?? row.value.engine, row.value.body),
      revision: row.web!.revision,
      createdAt: row.web?.createdAt ?? "",
      updatedAt: row.web?.updatedAt ?? "",
      kbId: row.value.parent,
      docId: row.web?.docId,
    };
  }
  return {
    list: () => rows.filter(available).map(summary),
    groups: index,
    file(id: string): CachedDrawingFile | undefined {
      const row = rows.find(r => r.value.id === id && available(r));
      if (!row?.value.body || row.dirty || row.flight || row.refresh) return;
      return { ...summary(row), sceneJson: row.value.body };
    },
  };
}
