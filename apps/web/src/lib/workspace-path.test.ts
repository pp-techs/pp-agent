import { describe, expect, it } from "vite-plus/test";

import { absolutePath } from "./workspace-path";

describe("absolutePath", () => {
  it("joins a workspace path to its folder", () => {
    expect(absolutePath("/work/a", "docs/b.md")).toBe("/work/a/docs/b.md");
    expect(absolutePath("/", "b.md")).toBe("/b.md");
    expect(absolutePath("/work/a", "")).toBe("/work/a");
  });

  it("writes the path with backslashes in a Windows folder", () => {
    expect(absolutePath("C:\\work\\a", "docs/b.md")).toBe("C:\\work\\a\\docs\\b.md");
    expect(absolutePath("C:\\", "b.md")).toBe("C:\\b.md");
  });
});
