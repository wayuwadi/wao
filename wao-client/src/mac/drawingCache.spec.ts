import { expect, it } from "vitest";
import { drawingCache } from "./drawingCache";
import { EMPTY_DRAWIO_SCENE, type Row } from "./sync";

it("草图立即读取已有版本，过滤过期、撤权和待同步的编辑副本", () => {
  const item: Row = {
    value: { id: "a", title: "本机", kind: "drawing", body: "x".repeat(12_000_000), shared: false },
    key: "drawing:a", web: { revision: 2 }, files: [], deadline: 0,
  };
  expect(drawingCache([item]).file("a")?.sceneJson === item.value.body).toBe(true);
  expect(drawingCache([item]).file("a")?.engine).toBe("excalidraw");
  expect(drawingCache([item]).list()[0]).not.toHaveProperty("sceneJson");
  expect(drawingCache([item]).list()[0]?.engine).toBe("excalidraw");
  for (const flags of [{ deadline: -1 }, { deleted: true }, { purge: true }, { blocked: "撤销" }, { web: {} }]) {
    const cache = drawingCache([{ ...item, ...flags }]);
    expect(cache.file("a")).toBeUndefined();
    expect(cache.list()).toEqual([]);
  }
  expect(drawingCache([{ ...item, dirty: true }]).file("a")).toBeUndefined();
});

it("缓存摘要与详情准确透传 drawio 引擎并在缺少 web.engine 时按场景信封推断", () => {
  const explicitDrawio: Row = {
    value: { id: "d1", title: "架构图", kind: "drawing", engine: "drawio", body: EMPTY_DRAWIO_SCENE, shared: false },
    key: "drawing:d1",
    web: { revision: 3, engine: "drawio", createdAt: "2026-12-22T00:00:00Z", updatedAt: "2026-12-22T01:00:00Z" },
    files: [],
    deadline: 0,
  };
  const inferredDrawio: Row = {
    value: { id: "d2", title: "推断流程图", kind: "drawing", body: EMPTY_DRAWIO_SCENE, shared: false },
    key: "drawing:d2",
    web: { revision: 1, createdAt: "2026-12-22T00:00:00Z", updatedAt: "2026-12-22T00:00:00Z" },
    files: [],
    deadline: 0,
  };
  const cache = drawingCache([explicitDrawio, inferredDrawio]);
  expect(cache.list().map((item) => ({ id: item.id, engine: item.engine }))).toEqual([
    { id: "d1", engine: "drawio" },
    { id: "d2", engine: "drawio" },
  ]);
  expect(cache.file("d1")).toMatchObject({ id: "d1", engine: "drawio", sceneJson: EMPTY_DRAWIO_SCENE });
  expect(cache.file("d2")).toMatchObject({ id: "d2", engine: "drawio", sceneJson: EMPTY_DRAWIO_SCENE });
});
