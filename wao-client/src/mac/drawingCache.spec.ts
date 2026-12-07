import { expect, it } from "vitest";
import { drawingCache } from "./drawingCache";
import type { Row } from "./sync";

it("草图立即读取已有版本，过滤过期、撤权和待同步的编辑副本", () => {
  const item: Row = {
    value: { id: "a", title: "本机", kind: "drawing", body: "x".repeat(12_000_000), shared: false },
    key: "drawing:a", web: { revision: 2 }, files: [], deadline: 0,
  };
  expect(drawingCache([item]).file("a")?.sceneJson === item.value.body).toBe(true);
  expect(drawingCache([item]).list()[0]).not.toHaveProperty("sceneJson");
  for (const flags of [{ deadline: -1 }, { deleted: true }, { purge: true }, { blocked: "撤销" }, { web: {} }]) {
    const cache = drawingCache([{ ...item, ...flags }]);
    expect(cache.file("a")).toBeUndefined();
    expect(cache.list()).toEqual([]);
  }
  expect(drawingCache([{ ...item, dirty: true }]).file("a")).toBeUndefined();
});
