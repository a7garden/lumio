import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

/**
 * Full-size image viewer. The trigger (children) is wrapped in a button that
 * opens a centered dialog showing the image at native resolution. Used for
 * the small key/last-frame thumbnails in the Shots workspace and the look-dev
 * reference images — every place a generated frame is shown as a tiny preview.
 *
 * The dialog carries a visually-hidden, localized title so Radix a11y is
 * satisfied without visible header chrome.
 */
export function ImageLightbox({
  src,
  alt,
  caption,
  children,
}: {
  src: string;
  alt: string;
  /** Optional caption rendered below the image. */
  caption?: string;
  /** The thumbnail/trigger element. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("common.previewImage")}
        title={t("common.zoomHint")}
        className="cursor-zoom-in rounded transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
      >
        {children}
      </button>
      <DialogContent
        closeLabel={t("common.close")}
        className="max-w-4xl gap-0 border-border bg-background/95 p-2"
      >
        <DialogTitle className="sr-only">{t("common.previewImage")}</DialogTitle>
        <DialogDescription className="sr-only">{alt}</DialogDescription>
        <img
          src={src}
          alt={alt}
          className="max-h-[82vh] w-full rounded-md object-contain"
        />
        {caption && (
          <p className="px-2 pb-1 pt-2 text-sm text-muted-foreground">{caption}</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
