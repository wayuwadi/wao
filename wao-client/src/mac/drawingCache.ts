import type { Row } from "./sync";
import { seconds } from "./sync";
import type { DrawingFileSummary, DrawingFile, DrawingGroupIndex } from "../../../wao-web/src/types/drawingDirectory";

// The native sync snapshot includes the server revision. Never invent one for an editor.
export function drawingCache(rows: Row[], index?: DrawingGroupIndex) {
  const available = (r: Row) =>
    r.value.kind === "drawing" && !r.deleted && !r.blocked && !r.purge && !r.conflict &&
    (!r.deadline || r.deadline > seconds()) && Number.isSafeInteger(r.web?.revision) && r.web!.revision > 0;
  function summary(row: Row): DrawingFileSummary {
    return {
      id: row.value.id,
      title: row.value.title,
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
    file(id: string): DrawingFile | undefined {
      const row = rows.find(r => r.value.id === id && available(r));
      if (!row?.value.body || row.dirty || row.flight || row.refresh) return;
      return { ...summary(row), sceneJson: row.value.body };
    },
  };
}
