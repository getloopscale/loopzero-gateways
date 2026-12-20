/**
 * Readiness report — which platforms can actually be exercised right now.
 *
 * This is the one suite that always runs, with or without credentials. It does
 * not talk to any API; it answers the question you ask before a live run: "what
 * is wired up, and what is each missing?"
 *
 * It exists because the honest state of a live suite is otherwise invisible. Ten
 * platforms with nine skipped and one green reads, at a glance, exactly like ten
 * platforms passing. Printing the gap turns that glance into information.
 */

import { describe, expect, it } from "vitest";

import { has, liveRunEnabled, missingFor } from "../src/credentials.js";
import { PLATFORMS, type PlatformSpec } from "../src/platforms.js";
import { reachabilityOf } from "../src/reachability.js";
import { findUnmetRequirements, parseRequiredPlatforms } from "../src/required-platforms.js";

/** The lines describing one platform: its status, then each gap and how to close it. */
/**
 * The three states a platform can be in.
 *
 * Credentials present and the server not answering is the THIRD one, and the one that used to read
 * as ready — which is how a live run came to spend two minutes failing 16 tests to discover that a
 * container was stopped.
 */
function markFor(missing: readonly string[], reachable: boolean | undefined): string {
  if (missing.length > 0) return "missing";
  return reachable === false ? "down   " : "ready  ";
}

function describeRow(
  spec: PlatformSpec,
  missing: readonly string[],
  reachable: boolean | undefined,
): string[] {
  const mark = markFor(missing, reachable);
  const lines = [`  [${mark}] ${spec.label.padEnd(26)} (${spec.transport})`];
  const docs = [...spec.credentials, ...spec.target];
  for (const name of missing) {
    const doc = docs.find((c) => c.name === name);
    lines.push(`             ${name} — ${doc?.what ?? ""}`);
    if (doc !== undefined) lines.push(`             ↳ ${doc.where}`);
  }
  if (missing.length === 0 && reachable === false) {
    lines.push(`             ${spec.reachableVia} points at a server that is not answering`);
  }
  if (missing.length > 0 && spec.caveat !== undefined) {
    lines.push(`             ⚠ ${spec.caveat}`);
  }
  return lines;
}

describe("live-test readiness", () => {
  it("reports what is configured, and what each missing platform still needs", async () => {
    const rows = await Promise.all(
      PLATFORMS.map(async (spec) => {
        const missing = missingFor(spec);
        const reachable = missing.length === 0 ? await reachabilityOf(spec) : undefined;
        // A provisioned platform whose server is down is NOT ready, whatever `.env` holds.
        return { spec, missing, reachable, ready: missing.length === 0 && reachable !== false };
      }),
    );

    const ready = rows.filter((r) => r.ready).length;
    const lines = [
      "",
      `Live run enabled (INTEGRATION_LIVE): ${liveRunEnabled() ? "yes" : "NO — suites will skip"}`,
      `Platforms ready: ${ready}/${rows.length}`,
      "",
      ...rows.flatMap((row) => describeRow(row.spec, row.missing, row.reachable)),
      "",
    ];
    process.stdout.write(`${lines.join("\n")}\n`);

    // The report is the point; the assertion only guards the report itself.
    expect(rows.length).toBe(PLATFORMS.length);
  });

  it("fails when a platform this environment declares as required is not configured", () => {
    // The gap #32 was reaching for, though not the one it described. A skip is
    // as green as a pass, and `Integration (live)` gates release — so a secret
    // that is deleted, renamed or emptied silently turns its platform off and
    // lets a publish through on a signal that verified nothing.
    //
    // Expired credentials never had this problem: the positive connect() test
    // runs and fails. This covers the credential that stops being PRESENT.
    //
    // Opt-in, because only the environment knows what it should hold. Unset —
    // the local default — requires nothing and this assertion is a no-op.
    const required = parseRequiredPlatforms(
      process.env.INTEGRATION_REQUIRE_PLATFORMS,
      PLATFORMS.map((p) => p.id),
    );
    const unmet = findUnmetRequirements(
      required,
      PLATFORMS.map((spec) => ({ id: spec.id, missing: missingFor(spec) })),
    );

    expect(
      unmet,
      unmet.length === 0
        ? ""
        : `INTEGRATION_REQUIRE_PLATFORMS demands these platforms, and they are not configured:\n${unmet
            .map((row) => `  ${row.id} — missing ${row.missing.join(", ")}`)
            .join("\n")}\nEither restore the credentials or stop requiring the platform.`,
    ).toEqual([]);
  });

  it("never reads a credential VALUE into the report", () => {
    // A readiness report that printed values would leak every secret into CI
    // logs. It may only ever answer set/not-set.
    for (const spec of PLATFORMS) {
      for (const cred of [...spec.credentials, ...spec.target]) {
        expect(typeof has(cred.name)).toBe("boolean");
      }
    }
  });

  it("gives every platform at least one credential and one target", () => {
    // A platform with no target has nowhere safe to send, and would otherwise
    // look "ready" while being untestable.
    for (const spec of PLATFORMS) {
      expect(spec.credentials.length, `${spec.id} credentials`).toBeGreaterThan(0);
      expect(spec.target.length, `${spec.id} target`).toBeGreaterThan(0);
    }
  });

  it("uses a unique environment variable name across every platform", () => {
    // Two platforms sharing a name would silently authenticate one with the
    // other's credential.
    const seen = new Map<string, string>();
    for (const spec of PLATFORMS) {
      for (const cred of [...spec.credentials, ...spec.target]) {
        const prior = seen.get(cred.name);
        expect(prior, `${cred.name} declared by both ${prior} and ${spec.id}`).toBeUndefined();
        seen.set(cred.name, spec.id);
      }
    }
  });
});

describe("gateway configuration readiness (offline, synthetic values)", () => {
  const field = (key: string, env: string, required: boolean, secret: boolean) => ({
    key,
    env,
    required,
    secret,
    description: key,
  });
  const descriptor = {
    platform: "telegram",
    transport: "socket",
    config: [
      field("token", "BOT_TOKEN", true, true),
      field("apiUrl", "API_URL", true, false),
      field("note", "NOTE", false, false),
    ],
  } as unknown as Parameters<typeof import("loopzero-gateway").configFromEnv>[0];

  it("names unset and blank required variables with their prefix", async () => {
    const { configFromEnv } = await import("loopzero-gateway");
    const env = { DEMO_BOT_TOKEN: "   ", BOT_TOKEN: "unprefixed" };
    const r = configFromEnv(descriptor, env, "DEMO_");
    expect(r.missing).toEqual(["DEMO_BOT_TOKEN", "DEMO_API_URL"]);
    expect(r.config).toEqual({});
    expect(r.secrets).toEqual([]);
  });

  it("is ready when every required variable is present, and masks only secrets", async () => {
    const { configFromEnv } = await import("loopzero-gateway");
    const r = configFromEnv(
      descriptor,
      { DEMO_BOT_TOKEN: " synthetic-token \n", DEMO_API_URL: "https://example.invalid" },
      "DEMO_",
    );
    expect(r.missing).toEqual([]);
    expect(r.config).toEqual({ token: "synthetic-token", apiUrl: "https://example.invalid" });
    expect(r.secrets).toEqual(["synthetic-token"]);
  });
});
