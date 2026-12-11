// Reads `.changeset/` the way `@changesets/read` does: the `ignore` list from `config.json` and,
// per pending changeset, the package names its front matter releases. Local files only.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const BUMPS = new Set(["major", "minor", "patch", "none"]);
const GLOB_CHARACTERS = /[*?[\]{}!]/;
// A bare name cannot start with `@`: YAML reserves it, so changesets refuses it too.
const RELEASE_LINE = /^(?:"([^"]+)"|'([^']+)'|([^\s"'@:][^\s"':]*))\s*:\s*(\S+)$/;

class ChangesetReadError extends Error {
  constructor(message) {
    super(message);
    this.name = "ChangesetReadError";
  }
}

function readIgnore(changesetDir) {
  const configPath = join(changesetDir, "config.json");
  if (!existsSync(configPath)) {
    throw new ChangesetReadError(`${configPath}: no changesets config in ${changesetDir}`);
  }
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch (error) {
    throw new ChangesetReadError(`${configPath}: not valid JSON (${error.message})`);
  }
  const ignore = config.ignore ?? [];
  if (!Array.isArray(ignore) || ignore.some((entry) => typeof entry !== "string")) {
    throw new ChangesetReadError(`${configPath}: "ignore" must be a list of package names`);
  }
  const glob = ignore.find((entry) => GLOB_CHARACTERS.test(entry));
  if (glob !== undefined) {
    throw new ChangesetReadError(
      `${configPath}: ignore entry "${glob}" is a glob; only exact package names are supported`,
    );
  }
  return new Set(ignore);
}

// The files `@changesets/read` reads: Markdown, not a dotfile, not a readme in any letter case.
function pendingChangesets(changesetDir) {
  return readdirSync(changesetDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(".") && name.toLowerCase() !== "readme.md")
    .sort();
}

function parseRelease(line, file) {
  const match = line.match(RELEASE_LINE);
  if (match === null) {
    throw new ChangesetReadError(`${file}: malformed front matter line "${line}"`);
  }
  const [, doubleQuoted, singleQuoted, bare, bump] = match;
  if (!BUMPS.has(bump)) {
    throw new ChangesetReadError(`${file}: unknown bump "${bump}" in front matter line "${line}"`);
  }
  return doubleQuoted ?? singleQuoted ?? bare;
}

// The package names a changeset releases: the lines between its first two `---` lines.
function releasedPackages(file) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (lines[0]?.trim() !== "---" || close === -1) {
    throw new ChangesetReadError(`${file}: no front matter between two "---" lines`);
  }
  return lines
    .slice(1, close)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .map((line) => parseRelease(line, file));
}

/** The `ignore` set and, per pending changeset, the package names it releases. */
export function readChangesets(changesetDir) {
  const ignore = readIgnore(changesetDir);
  const changesets = pendingChangesets(changesetDir).map((name) => ({
    name,
    packages: releasedPackages(join(changesetDir, name)),
  }));
  return { ignore, changesets };
}
