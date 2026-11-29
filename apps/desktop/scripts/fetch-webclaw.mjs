#!/usr/bin/env node
/**
 * Downloads the webclaw binary (AGPL-3.0, https://github.com/0xMassi/webclaw) for one platform into
 * resources/webclaw/<os>-<arch>/, where electron-builder picks it up (extraResources) and the app
 * finds it in development. The archive is checked against the SHA-256 pinned below.
 *
 *   node scripts/fetch-webclaw.mjs                       this computer
 *   node scripts/fetch-webclaw.mjs --platform win32 --arch x64
 *   node scripts/fetch-webclaw.mjs --require             fail when there is no build for the target
 *
 * Without a build for the target (Windows on ARM) it prints a warning and stops: the app then
 * converts pages with its own code. To update, change VERSION and the hashes from the release's
 * SHA256SUMS file.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "0.7.5";

/** `<platform>-<arch>` (Node names) → release asset and its SHA-256. Linux uses the static musl builds. */
const ASSETS = {
  "darwin-arm64": [
    "aarch64-apple-darwin.tar.gz",
    "391946f10896f07e8b1051aa70c659d480b9095a05e3eed26aac5afe97bd3d3f",
  ],
  "darwin-x64": [
    "x86_64-apple-darwin.tar.gz",
    "ef78b43008a7994998e8815f74f8217f63935b306e2cb0d29f35e723e1334227",
  ],
  "linux-arm64": [
    "aarch64-unknown-linux-musl.tar.gz",
    "2572fe6365b66cb8ad608c9160b798fe43ff056e316fc07428574a238777d043",
  ],
  "linux-x64": [
    "x86_64-unknown-linux-musl.tar.gz",
    "5b9b422a4ab39fdedadd30beb8be5a5409d668cc9c4ce7a2aaa267b16dc9d657",
  ],
  "win32-x64": [
    "x86_64-pc-windows-msvc.zip",
    "1879236671f8d93d832991078e524510c5d247def565cbe30a6d3c08646b8482",
  ],
};

function option(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

const platform = option("platform") ?? process.platform;
const arch = option("arch") ?? process.arch;
const required = process.argv.includes("--require");
const asset = ASSETS[`${platform}-${arch}`];

if (!asset) {
  const message = `webclaw has no build for ${platform}-${arch}; pages will be converted without it.`;
  if (required) {
    console.error(message);
    process.exit(1);
  }
  console.warn(message);
  process.exit(0);
}

const [suffix, sha256] = asset;
const os = platform === "darwin" ? "mac" : platform === "win32" ? "win" : "linux";
const binaryName = platform === "win32" ? "webclaw.exe" : "webclaw";
const target = join(
  fileURLToPath(new URL("../resources/webclaw/", import.meta.url)),
  `${os}-${arch}`,
);
const binaryPath = join(target, binaryName);
const stamp = join(target, ".version");

if (existsSync(binaryPath) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === VERSION) {
  console.log(`webclaw ${VERSION} is already in ${target}`);
  process.exit(0);
}

const name = `webclaw-v${VERSION}-${suffix}`;
const url = `https://github.com/0xMassi/webclaw/releases/download/v${VERSION}/${name}`;
console.log(`Downloading ${url}`);
const response = await fetch(url);
if (!response.ok) {
  console.error(`Download failed: ${response.status} ${response.statusText}`);
  process.exit(1);
}
const archive = Buffer.from(await response.arrayBuffer());
const actual = createHash("sha256").update(archive).digest("hex");
if (actual !== sha256) {
  console.error(`Checksum mismatch for ${name}: expected ${sha256}, got ${actual}`);
  process.exit(1);
}

/**
 * Windows: the tar.exe of Windows itself (bsdtar), which reads .zip files. The `tar` that Git's bash
 * puts first in PATH is GNU tar: it takes `C:` for a remote host and cannot read zip.
 */
function extract(file, dir) {
  if (process.platform === "win32") {
    const system32 = join(process.env.SystemRoot ?? "C:\\Windows", "System32");
    execFileSync(join(system32, "tar.exe"), ["-xf", file, "-C", dir], { stdio: "inherit" });
  } else if (file.endsWith(".zip"))
    execFileSync("unzip", ["-q", file, "-d", dir], { stdio: "inherit" });
  else execFileSync("tar", ["-xzf", file, "-C", dir], { stdio: "inherit" });
}

const work = mkdtempSync(join(tmpdir(), "webclaw-"));
try {
  const file = join(work, name);
  writeFileSync(file, archive);
  extract(file, work);
  mkdirSync(target, { recursive: true });
  copyFileSync(join(work, name.replace(/\.(tar\.gz|zip)$/, ""), binaryName), binaryPath);
  if (platform !== "win32") chmodSync(binaryPath, 0o755);
  writeFileSync(stamp, `${VERSION}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`webclaw ${VERSION} installed in ${target}`);
