// `changeset version` refuses a changeset that names an ignored package beside one it versions
// ("Found mixed changeset ... Mixed changesets that contain both ignored and not ignored packages
// are not allowed"), and the release cut stops there. ADR-0009 keeps packages in `ignore` until
// the core they need is on npm, so every changeset has to name ignored packages alone or not at all.
// This guard reads the two inputs that refusal depends on, so the next mixed file fails CI on the
// commit that adds it instead of at a release cut.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { readChangesets } from "../lib/changesets.mjs";

const repositoryChangesetDir = fileURLToPath(new URL("../../.changeset/", import.meta.url));

/** The sorted names of pending changesets that name an ignored and a versioned package. */
function mixedChangesets(changesetDir) {
  const { ignore, changesets } = readChangesets(changesetDir);
  return changesets
    .filter(
      ({ packages }) => packages.some((n) => ignore.has(n)) && packages.some((n) => !ignore.has(n)),
    )
    .map(({ name }) => name)
    .sort();
}

describe("pending changesets", () => {
  it("the_repository_lists_no_mixed_changeset", () => {
    expect(mixedChangesets(repositoryChangesetDir)).toEqual([]);
  });
});

describe("mixedChangesets", () => {
  let dir;

  function fixture(ignore, files) {
    dir = mkdtempSync(join(tmpdir(), "mixed-changesets-"));
    if (ignore !== undefined) {
      writeFileSync(join(dir, "config.json"), JSON.stringify({ ignore }));
    }
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
    }
    return dir;
  }

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const ignored = ["loopzero-gateway-held"];

  it("names_a_changeset_listing_an_ignored_and_a_versioned_package", () => {
    const changesetDir = fixture(ignored, {
      "mixed.md": '---\n"loopzero-gateway-held": minor\n"loopzero-gateway": patch\n---\n\nBoth.\n',
      "clean.md": '---\n"loopzero-gateway": patch\n---\n\nOne.\n',
    });
    expect(mixedChangesets(changesetDir)).toEqual(["mixed.md"]);
  });

  it("passes_a_changeset_naming_only_ignored_packages", () => {
    const changesetDir = fixture(ignored, {
      "held.md": '---\n"loopzero-gateway-held": minor\n---\n\nHeld back.\n',
    });
    expect(mixedChangesets(changesetDir)).toEqual([]);
  });

  it("passes_a_changeset_naming_only_versioned_packages", () => {
    const changesetDir = fixture(ignored, {
      "core.md": '---\n"loopzero-gateway": patch\n"loopzero-gateway-slack": minor\n---\n\nCore.\n',
    });
    expect(mixedChangesets(changesetDir)).toEqual([]);
  });

  it("passes_an_empty_changeset", () => {
    const changesetDir = fixture(ignored, { "empty.md": "---\n---\n" });
    expect(mixedChangesets(changesetDir)).toEqual([]);
  });

  it("skips_dotfiles_and_a_readme_in_any_case", () => {
    const mixedText = '---\n"loopzero-gateway-held": minor\n"loopzero-gateway": patch\n---\n';
    const changesetDir = fixture(ignored, {
      ".draft.md": mixedText,
      "README.md": mixedText,
      "Readme.md": "# Changesets\n\nNo front matter here.\n",
    });
    expect(mixedChangesets(changesetDir)).toEqual([]);
  });

  it("parses_crlf_and_single_quoted_front_matter", () => {
    const changesetDir = fixture(ignored, {
      "crlf.md": "---\r\n'loopzero-gateway-held': minor\r\n'loopzero-gateway': patch\r\n---\r\n",
    });
    expect(mixedChangesets(changesetDir)).toEqual(["crlf.md"]);
  });

  it("parses_an_unquoted_unscoped_package_name", () => {
    // Unscoped names are valid bare YAML keys, so a hand-written changeset may leave them unquoted.
    const changesetDir = fixture(ignored, {
      "bare.md": "---\nloopzero-gateway-held: minor\nloopzero-gateway: patch\n---\n",
    });
    expect(mixedChangesets(changesetDir)).toEqual(["bare.md"]);
  });

  it("refuses_a_missing_config_naming_the_directory", () => {
    const changesetDir = fixture(undefined, {});
    expect(() => mixedChangesets(changesetDir)).toThrow(`no changesets config in ${changesetDir}`);
  });

  it("refuses_an_ignore_key_that_is_absent_or_not_an_array_naming_the_config", () => {
    const changesetDir = fixture(ignored, {});
    const configPath = join(changesetDir, "config.json");
    for (const config of [{ ignore: "loopzero-gateway-held" }, { ignore: [1] }]) {
      writeFileSync(configPath, JSON.stringify(config));
      expect(() => mixedChangesets(changesetDir)).toThrow(
        `${configPath}: "ignore" must be a list of package names`,
      );
    }
  });

  it("reads_an_absent_ignore_key_as_an_empty_list_as_changesets_does", () => {
    const changesetDir = fixture(ignored, {
      "core.md": '---\n"a": patch\n---\n',
    });
    writeFileSync(join(changesetDir, "config.json"), "{}");
    expect(mixedChangesets(changesetDir)).toEqual([]);
  });

  it("refuses_an_ignore_entry_with_a_glob_naming_the_entry", () => {
    for (const entry of [
      "loopzero-gateway-*",
      "loopzero-gateway-?",
      "[a]",
      "{a,b}",
      "!a",
      "a]",
      "a}",
    ]) {
      const changesetDir = fixture([entry], {});
      expect(() => mixedChangesets(changesetDir)).toThrow(`ignore entry "${entry}" is a glob`);
      rmSync(changesetDir, { recursive: true, force: true });
    }
  });

  it("refuses_unclosed_front_matter_naming_the_file", () => {
    for (const text of ['---\n"loopzero-gateway": patch\n', 'Title\n---\n"a": patch\n---\n']) {
      const changesetDir = fixture(ignored, { "broken.md": text });
      expect(() => mixedChangesets(changesetDir)).toThrow(
        `${join(changesetDir, "broken.md")}: no front matter between two "---" lines`,
      );
      rmSync(changesetDir, { recursive: true, force: true });
    }
  });

  it("refuses_a_front_matter_line_it_cannot_read", () => {
    const changesetDir = fixture(ignored, {
      "colon.md": '---\n"loopzero-gateway-held" patch\n---\n',
    });
    const colonFile = join(changesetDir, "colon.md");
    expect(() => mixedChangesets(changesetDir)).toThrow(
      `${colonFile}: malformed front matter line ""loopzero-gateway-held" patch"`,
    );
    // A bare name starting with @ is refused too, colon or not.
    writeFileSync(colonFile, "---\n@scope/held: patch\n---\n");
    expect(() => mixedChangesets(changesetDir)).toThrow(
      `${colonFile}: malformed front matter line "@scope/held: patch"`,
    );
    writeFileSync(colonFile, '---\n"loopzero-gateway": pach\n---\n');
    expect(() => mixedChangesets(changesetDir)).toThrow(
      `${colonFile}: unknown bump "pach" in front matter line`,
    );
  });

  it("reads_a_changeset_directory_with_a_subdirectory", () => {
    const changesetDir = fixture(ignored, {
      "core.md": '---\n"loopzero-gateway": patch\n---\n',
    });
    mkdirSync(join(changesetDir, "set-aside.md"));
    expect(mixedChangesets(changesetDir)).toEqual([]);
  });
});
