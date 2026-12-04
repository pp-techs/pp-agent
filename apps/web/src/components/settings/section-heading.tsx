import type * as React from "react";

/**
 * The top of a Settings page: what it is for, with its actions on the right. The breadcrumb (or the
 * tab) already names the page, so the title is only read out by screen readers.
 */
export function SectionHeading({
  title,
  description,
  children,
}: {
  title: string;
  description: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 className="sr-only">{title}</h2>
      <p className="min-w-0 flex-1 basis-64 text-sm text-muted-foreground">{description}</p>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}
