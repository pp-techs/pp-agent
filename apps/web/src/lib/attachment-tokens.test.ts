import { expect, it } from "vite-plus/test";

import { insertTokens, tokenFor, withoutAttachmentToken } from "./attachment-tokens";

const png = (name: string) => ({ name, mimeType: "image/png" });
const pdf = { name: "report.pdf", mimeType: "application/pdf" };

it("numbers images in sending order and names the other files", () => {
  const list = [pdf, png("a.png"), png("b.png")];
  expect(list.map((_, index) => tokenFor(list, index))).toEqual([
    "[File: report.pdf]",
    "[Image #1]",
    "[Image #2]",
  ]);
});

it("drops the removed image's mark and renumbers the ones after it", () => {
  const list = [png("a.png"), png("b.png"), png("c.png")];
  expect(withoutAttachmentToken("see [Image #1] and [Image #2] then [Image #3]", list, 0)).toBe(
    "see and [Image #1] then [Image #2]",
  );
  expect(withoutAttachmentToken("[Image #2] first", list, 1)).toBe("first");
});

it("removes a file's mark once", () => {
  expect(withoutAttachmentToken("a [File: report.pdf] b", [pdf], 0)).toBe("a b");
});

it("inserts marks at the caret as separate words", () => {
  const result = insertTokens("compare with this", ["[Image #1]"], 12, 12);
  expect(result.draft).toBe("compare with [Image #1] this");
  expect(result.caret).toBe("compare with [Image #1]".length);
});
