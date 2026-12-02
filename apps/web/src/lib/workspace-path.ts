/**
 * The absolute path of a workspace file, written with the folder's separator (paths in the
 * workspace always use "/").
 */
export function absolutePath(root: string, path: string): string {
  const windows = root.includes("\\") && !root.includes("/");
  const separator = windows ? "\\" : "/";
  const relative = windows ? path.replaceAll("/", "\\") : path;
  if (!relative) return root;
  return root.endsWith(separator) ? root + relative : `${root}${separator}${relative}`;
}
