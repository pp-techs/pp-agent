import * as React from "react";
import { cn } from "@workspace/ui/lib/utils";

/** A site's favicon, or `fallback` when there is none or the image cannot be drawn. */
export function SiteIcon({
  src,
  fallback,
  className,
}: {
  src: string | null | undefined;
  fallback: React.ReactNode;
  className?: string;
}) {
  const [broken, setBroken] = React.useState<string | null>(null);
  if (!src || src === broken) return <>{fallback}</>;
  return (
    <img
      src={src}
      alt=""
      draggable={false}
      className={cn("size-4 shrink-0 rounded-sm object-contain", className)}
      onError={() => setBroken(src)}
    />
  );
}
