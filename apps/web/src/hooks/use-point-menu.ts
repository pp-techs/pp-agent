import * as React from "react";

/**
 * A menu opened at the point of a right click. It mounts on the first right click, not for each of
 * up to thousands of rows, and then stays so it can animate closed.
 */
export function usePointMenu() {
  // Where the right click happened; the menu is open while it is set.
  const [point, setPoint] = React.useState<{ x: number; y: number } | null>(null);
  const [mounted, setMounted] = React.useState(false);
  const anchor = React.useMemo(
    () =>
      point
        ? { getBoundingClientRect: () => DOMRect.fromRect({ x: point.x, y: point.y }) }
        : undefined,
    [point],
  );
  const open = React.useCallback((x: number, y: number) => {
    setMounted(true);
    setPoint({ x, y });
  }, []);
  const close = React.useCallback(() => setPoint(null), []);
  return { point, mounted, anchor, open, close };
}
