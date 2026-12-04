import { t } from "./i18n.ts";

/** A GitHub repository holding skills, as `npx skills add` accepts it. */
export interface SkillSource {
  owner: string;
  repo: string;
  /** The ref, then possibly a folder. Empty for the whole default branch. */
  tree: string[];
  /** Skills named in the source (`owner/repo@name`, `--skill name`). */
  skills: string[];
}

export interface SkillDownload {
  data: Buffer;
  /** Folder of the repository to look in; "" for all of it. */
  within: string;
}

/** Compressed size at which a download is given up. */
const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;
/** Branch names may hold slashes, so this many segments of a tree address are tried as the ref. */
const MAX_REF_SEGMENTS = 4;

const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const REPO = /^[A-Za-z0-9._-]+$/;

/** Reads a GitHub address, `owner/repo[/folder][@skill]`, or a pasted `npx skills add …` command. */
export function parseSkillSource(input: string): SkillSource {
  const invalid = () => new Error(t("skills.sourceInvalid"));
  const words = input.trim().split(/\s+/);
  const skills: string[] = [];
  let address = words[0] ?? "";
  if (words.length > 1) {
    const add = words.indexOf("add");
    if (add < 0 || !words.slice(0, add).some((word) => /^skills(@.*)?$/.test(word)))
      throw invalid();
    const args = words.slice(add + 1);
    address = "";
    for (let index = 0; index < args.length; index++) {
      const arg = args[index] ?? "";
      if (arg === "--skill" || arg === "-s") {
        const name = args[++index]?.replaceAll(/^["']|["']$/g, "");
        if (name && name !== "*") skills.push(name);
      } else if (!arg.startsWith("-") && !address) address = arg;
    }
  }

  const url = /^(?:https?:\/\/)?(?:www\.)?github\.com\/(.+)$/i.exec(address);
  let path = url?.[1] ?? address;
  if (!url && /^[a-z+]+:|^git@|^[./~]/i.test(path)) throw invalid();
  path = path.replace(/[?#].*$/, "");
  if (!url) {
    const at = path.lastIndexOf("@");
    if (at > 0) {
      skills.push(path.slice(at + 1));
      path = path.slice(0, at);
    }
  }

  const [owner = "", name = "", ...rest] = path.split("/").filter(Boolean);
  const repo = name.replace(/\.git$/, "");
  if (!OWNER.test(owner) || !REPO.test(repo) || /^\.+$/.test(repo)) throw invalid();

  let tree: string[] = [];
  if (url && rest.length > 0) {
    if (rest[0] !== "tree" && rest[0] !== "blob") throw invalid();
    tree = rest.slice(1).map(decodeSegment);
    if (tree.at(-1) === "SKILL.md") tree.pop();
  } else if (rest.length > 0) {
    tree = ["HEAD", ...rest];
  }
  if (tree.some((segment) => segment === "." || segment === "..")) throw invalid();
  return { owner, repo, tree, skills };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Downloads the repository as a zip archive. Only public repositories can be read. */
export async function downloadSkillSource(
  source: SkillSource,
  request: typeof fetch = fetch,
): Promise<SkillDownload> {
  const { owner, repo } = source;
  const tree = source.tree.length > 0 ? source.tree : ["HEAD"];
  for (let length = 1; length <= Math.min(tree.length, MAX_REF_SEGMENTS); length++) {
    const ref = tree.slice(0, length).map(encodeURIComponent).join("/");
    let data: Buffer | null;
    try {
      const response = await request(`https://codeload.github.com/${owner}/${repo}/zip/${ref}`, {
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (response.status === 404) continue;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      data = await readLimited(response);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(t("skills.downloadFailed", { error: message }), { cause: error });
    }
    if (!data) throw new Error(t("skills.archiveTooLarge"));
    return { data, within: tree.slice(length).join("/") };
  }
  throw new Error(t("skills.sourceNotFound", { repo: `${owner}/${repo}` }));
}

/** The body, or null once it grows past the limit. */
async function readLimited(response: Response): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.byteLength;
    if (total > MAX_DOWNLOAD_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
