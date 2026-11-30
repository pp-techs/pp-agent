import type { Attachment, DesktopBridge } from "@workspace/shared";
import { create } from "zustand";

import { insertTokens, tokenFor, withoutAttachmentToken } from "@/lib/attachment-tokens";
import { i18n } from "@/lib/i18n";
import { newId } from "@/lib/id";

/** What the composer holds for an attachment; `preview` is a small picture for the composer only. */
export interface PreviewedAttachment extends Attachment {
  preview?: string;
}

export interface DraftAttachment extends PreviewedAttachment {
  id: string;
}

interface ComposerState {
  draft: string;
  setDraft: (draft: string) => void;
  attachments: DraftAttachment[];
  /** Adds attachments, and a mark for each into the draft where the caret is. */
  add: (attachments: PreviewedAttachment[]) => void;
  /** Drops an attachment and its mark from the draft. */
  remove: (id: string) => void;
  clear: () => void;
  /** Puts attachments back after a failed send. */
  restore: (attachments: DraftAttachment[]) => void;
}

/**
 * The draft and its attachments live outside the composer so files dropped anywhere on the chat,
 * and starter prompts on the empty chat, land in it.
 */
export const useComposerStore = create<ComposerState>()((set) => ({
  draft: "",
  setDraft: (draft) => set({ draft }),
  attachments: [],
  add: (incoming) =>
    set((state) => {
      if (incoming.length === 0) return state;
      const attachments = [
        ...state.attachments,
        ...incoming.map((attachment) => ({ ...attachment, id: newId() })),
      ];
      const tokens = incoming.map((_, index) =>
        tokenFor(attachments, state.attachments.length + index),
      );
      const textarea = document.querySelector<HTMLTextAreaElement>("textarea[data-composer-input]");
      // The textarea holds the draft without the chips in front of it.
      const offset = textarea ? state.draft.length - textarea.value.length : 0;
      const start = textarea ? textarea.selectionStart + offset : state.draft.length;
      const end = textarea ? textarea.selectionEnd + offset : start;
      const result = insertTokens(state.draft, tokens, start, end);
      requestAnimationFrame(() => {
        textarea?.focus();
        textarea?.setSelectionRange(result.caret - offset, result.caret - offset);
      });
      return { attachments, draft: result.draft };
    }),
  remove: (id) =>
    set((state) => {
      const index = state.attachments.findIndex((item) => item.id === id);
      if (index === -1) return state;
      return {
        attachments: state.attachments.filter((item) => item.id !== id),
        draft: withoutAttachmentToken(state.draft, state.attachments, index),
      };
    }),
  clear: () => set({ attachments: [] }),
  restore: (attachments) => set({ attachments }),
}));

/** The longest side of a composer preview, in pixels (shown at half that, sharp on dense screens). */
const PREVIEW_SIZE = 192;

/** A small picture of an image file; undefined for anything the browser cannot draw. */
async function previewOf(file: File): Promise<string | undefined> {
  if (!file.type.startsWith("image/")) return undefined;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, PREVIEW_SIZE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL("image/png");
  } catch {
    return undefined;
  }
}

/** Attaches files (picked, dropped or pasted); throws when one cannot be attached. */
export async function addFiles(bridge: DesktopBridge, files: File[]): Promise<void> {
  const [attachments, previews] = await Promise.all([
    toAttachments(bridge, files),
    Promise.all(files.map(previewOf)),
  ]);
  useComposerStore.getState().add(
    attachments.map((attachment, index) => ({
      ...attachment,
      preview: previews[index],
    })),
  );
}

async function toBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/**
 * Dropped files have a path on disk; pasted images do not, so their bytes travel inline.
 * Throws for a non-image without a path, which the agent could not open.
 */
async function toAttachments(bridge: DesktopBridge, files: File[]): Promise<Attachment[]> {
  // The web app has no paths to give: every file is copied to the computer first.
  const upload = bridge.files.upload?.bind(bridge.files);
  if (upload) return Promise.all(files.map((file) => upload(file)));
  return Promise.all(
    files.map(async (file) => {
      const path = bridge.files.pathFor(file);
      const mimeType = file.type || "application/octet-stream";
      if (path) return { name: file.name, mimeType, path };
      if (!mimeType.startsWith("image/")) {
        throw new Error(i18n.t("chat:composer.cantAttach", { name: file.name }));
      }
      const extension = mimeType.split("/")[1] ?? "png";
      return {
        name: file.name || `pasted-image.${extension}`,
        mimeType,
        data: await toBase64(file),
      };
    }),
  );
}
