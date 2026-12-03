import { describe, expect, test } from "vite-plus/test";
import { moveTo } from "./reorder.ts";

describe("moveTo", () => {
  const ids = ["a", "b", "c"];

  test("moves an item up or down into a gap", () => {
    expect(moveTo(ids, "c", 0)).toEqual(["c", "a", "b"]);
    expect(moveTo(ids, "a", 3)).toEqual(["b", "c", "a"]);
    expect(moveTo(ids, "a", 2)).toEqual(["b", "a", "c"]);
  });

  test("keeps the same array when nothing moves", () => {
    expect(moveTo(ids, "b", 1)).toBe(ids);
    expect(moveTo(ids, "b", 2)).toBe(ids);
    expect(moveTo(ids, "x", 0)).toBe(ids);
  });
});
