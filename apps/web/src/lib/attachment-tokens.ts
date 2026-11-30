import { insertTranscript } from "@/lib/voice-input";

/**
 * The marks that tie an attachment to a place in the message text. The agent reads them, so
 * "compare [Image #1] with [Image #2]" says which picture is which: images are numbered in the
 * order they are sent to the model, and a file carries its name (the agent finds it in the list
 * of attached files that follows the message).
 */

interface Attachable {
  name: string;
  mimeType: string;
}

/** The image types the agent hands to the model as pictures; the rest are attached as files. */
const MODEL_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export const isModelImage = (attachment: Pick<Attachable, "mimeType">): boolean =>
  MODEL_IMAGE_TYPES.has(attachment.mimeType);

const imageToken = (rank: number) => `[Image #${rank}]`;
const fileToken = (name: string) => `[File: ${name}]`;

/** The 1-based number of each model image in `attachments`, or 0 for anything else. */
export function imageRanks(attachments: readonly Attachable[]): number[] {
  let rank = 0;
  return attachments.map((attachment) => (isModelImage(attachment) ? ++rank : 0));
}

/** The mark for `attachments[index]`, which sits at that index in a list of `attachments`. */
export function tokenFor(attachments: readonly Attachable[], index: number): string {
  const rank = imageRanks(attachments)[index] ?? 0;
  return rank > 0 ? imageToken(rank) : fileToken(attachments[index]?.name ?? "");
}

/** Removes `token` (every copy) with the space beside it, so no gap is left in the text. */
function stripToken(draft: string, token: string, all: boolean): string {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return draft.replace(
    new RegExp(`( ?)${escaped}( ?)`, all ? "g" : ""),
    (_mark, before: string, after: string) => (before && after ? " " : ""),
  );
}

/**
 * `draft` once `attachments[index]` is gone: its mark leaves the text and the images after it
 * move up a number, so the marks keep matching what is sent.
 */
export function withoutAttachmentToken(
  draft: string,
  attachments: readonly Attachable[],
  index: number,
): string {
  const rank = imageRanks(attachments)[index] ?? 0;
  if (rank === 0) return stripToken(draft, tokenFor(attachments, index), false);
  return stripToken(draft, imageToken(rank), true).replace(/\[Image #(\d+)\]/g, (mark, n) =>
    Number(n) > rank ? imageToken(Number(n) - 1) : mark,
  );
}

/** Puts `tokens` into `draft` in place of the selection, as words of their own. */
export function insertTokens(draft: string, tokens: readonly string[], start: number, end: number) {
  return insertTranscript(draft, tokens.join(" "), start, end);
}

/** Splits `text` into the plain stretches and the marks in it, to highlight the marks. */
export function splitTokens(text: string): { text: string; token: boolean }[] {
  const parts: { text: string; token: boolean }[] = [];
  let last = 0;
  for (const match of text.matchAll(/\[Image #\d+\]|\[File: [^\]\n]*\]/g)) {
    if (match.index > last) parts.push({ text: text.slice(last, match.index), token: false });
    parts.push({ text: match[0], token: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), token: false });
  return parts;
}
