import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
} from "@workspace/ui/components/attachment";
import { FileTextIcon, ImageIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { InlineImage } from "@/components/chat/inline-image";
import { imageRanks } from "@/lib/attachment-tokens";
import type { DraftAttachment } from "@/stores/composer-store";

/**
 * What is attached, above the text: images as pictures numbered like their `[Image #n]` marks in
 * the message, other files by name.
 */
export function ComposerAttachments({
  attachments,
  onRemove,
}: {
  attachments: DraftAttachment[];
  onRemove: (id: string) => void;
}) {
  const { t } = useTranslation("chat");
  const ranks = imageRanks(attachments);
  return (
    <div className="flex w-full flex-wrap items-center gap-2 px-4 pt-4">
      {attachments.map((attachment, index) => {
        const rank = ranks[index] ?? 0;
        const remove = (
          <button
            type="button"
            aria-label={t("composer.removeAttachment", { name: attachment.name })}
            className="absolute -top-1.5 -right-1.5 grid size-5 place-items-center rounded-full border bg-background text-muted-foreground shadow-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={() => onRemove(attachment.id)}
          >
            <XIcon className="size-3" />
          </button>
        );
        if (rank > 0) {
          return (
            <div key={attachment.id} className="relative size-16 shrink-0" title={attachment.name}>
              <div className="grid size-full place-items-center overflow-hidden rounded-xl bg-muted text-muted-foreground">
                {attachment.preview ? (
                  <img src={attachment.preview} alt="" className="size-full object-cover" />
                ) : attachment.data ? (
                  <InlineImage
                    data={attachment.data}
                    mimeType={attachment.mimeType}
                    alt=""
                    className="size-full object-cover"
                  />
                ) : (
                  <ImageIcon className="size-5" />
                )}
              </div>
              <span className="absolute bottom-1 left-1 rounded-md bg-black/60 px-1 text-[10px] leading-4 font-medium text-white">
                #{rank}
              </span>
              {remove}
            </div>
          );
        }
        return (
          <Attachment key={attachment.id} size="sm">
            <AttachmentMedia>
              <FileTextIcon />
            </AttachmentMedia>
            <AttachmentContent>
              <AttachmentTitle>{attachment.name}</AttachmentTitle>
            </AttachmentContent>
            <AttachmentActions>
              <AttachmentAction
                aria-label={t("composer.removeAttachment", { name: attachment.name })}
                onClick={() => onRemove(attachment.id)}
              >
                <XIcon />
              </AttachmentAction>
            </AttachmentActions>
          </Attachment>
        );
      })}
    </div>
  );
}
