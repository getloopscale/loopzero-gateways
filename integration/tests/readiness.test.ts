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
    lines.push(`             ↳ pnpm --filter loopzero-gateway-integration ${spec.id}:up`);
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

  it("is named, with a validation status, in the README table a reader trusts", async () => {
    // The README's Packages table carries a per-platform claim about what has been
    // exercised against the real platform. A reader takes that table as the whole set,
    // so a platform registered here and absent there does not read as "unknown" — it
    // reads as "does not exist", which is the more expensive kind of wrong.
    //
    // WHAT THIS CANNOT CHECK, and the reason it is worth saying out loud: whether each
    // status is still TRUE. That needs credentials and a live run, so it cannot happen
    // in CI. This closes the drift that can be closed — a package added and never
    // documented — and leaves the other one to the date printed beside the table.
    const { readFile } = await import("node:fs/promises");
    const readme = await readFile(new URL("../../README.md", import.meta.url), "utf8");
    const rows = readme
      .split("\n")
      .filter((line) => line.startsWith("| `loopzero-gateway"))
      .map((line) => line.split("|").map((cell) => cell.trim()));

    for (const platform of PLATFORMS) {
      const row = rows.find((cells) => cells[1] === `\`${platform.pkg}\``);
      expect(
        row,
        `${platform.pkg} is registered here and missing from the README table`,
      ).toBeDefined();
      // Four fields: the empty string before the leading pipe, then the three columns.
      expect(
        (row ?? [])[3],
        `${platform.pkg} has a README row with no validation status`,
      ).toBeTruthy();
    }
  });

  it("has a test directory for every platform id, and no orphan directories", async () => {
    // Keeps the registry and the suites from drifting apart: a platform added
    // here with no suite, or a suite for a platform nobody registered.
    //
    // `unit/` is named here rather than pattern-matched. It holds the tests for
    // the pure modules under `src/` — signature policy, port parsing, binary
    // resolution, `.env` writes — which talk to no API and must run on every
    // PR, not nightly. Naming the one exception keeps the gate closed for the
    // case it exists to catch: an exception list of one is still a list, and a
    // second entry has to be argued for.
    const NON_PLATFORM_DIRS = new Set(["unit"]);

    const { readdir } = await import("node:fs/promises");
    const entries = await readdir(new URL(".", import.meta.url), { withFileTypes: true });
    const dirs = entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .filter((name) => !NON_PLATFORM_DIRS.has(name));
    const ids = PLATFORMS.map((p) => p.id);
    for (const dir of dirs) {
      expect(ids, `tests/${dir}/ has no entry in PLATFORMS`).toContain(dir);
    }
    // The other direction, which this test claimed in its name and comment and
    // did not check. Teams, WhatsApp and SMS sat in the registry with no suite
    // at all for as long as it was one-sided — three of ten platforms invisible
    // while the readiness report stayed green, which is the failure this file
    // exists to make impossible.
    //
    // A platform with no credentials still gets a suite. It then skips with the
    // variable it wants named, and "9 skipped, 1 passed" is information; a
    // missing file is absence wearing the same colour as coverage.
    for (const id of ids) {
      expect(dirs, `PLATFORMS has "${id}" but tests/${id}/ does not exist`).toContain(id);
    }
  });
  it("drives every runtime export of the core, or says in writing why not", async () => {
    // The gap this file exists for, pointed at the core instead of at a
    // platform. Measured 2026-08-22: of the ten runtime exports of
    // `loopzero-gateway`, this package drove exactly ONE — `GatewayRunner` —
    // and nothing anywhere said so. `DeliveryRouter` had never been sent
    // through a real adapter; `post_outbound` had no production caller at all
    // (#38) and so could not have been observed live even in principle.
    //
    // A symbol is covered when the live suite NAMES it. That is a weaker claim
    // than "asserts its behaviour", and it is deliberately the claim being
    // made: this gate catches an export nobody thought about, not a weak test.
    // Whether the test is any good is what the mutation checks are for.
    //
    // Comments are stripped first. A gate that greps raw source is answered by
    // prose — including, embarrassingly, by the comment explaining the gate.
    // That exact mistake was made once in this repository and caught only
    // because the check was run against a deliberately broken input.
    const NOT_DRIVEN_LIVE: Record<string, string> = {
      refuseUnsupportedButtons:
        "pure check of the outbound buttons against the adapter's declared capabilities, no I/O. " +
        "Covered by packages/gateway/tests/delivery/outbound-buttons.test.ts",
      verifyHmac:
        "pure signature check, no I/O. Covered by packages/gateway/tests/verify-signature.test.ts",
      verifyDigest:
        "pure signature check, no I/O. Covered by packages/gateway/tests/verify-signature.test.ts",
      safeEqualString:
        "pure string compare, no I/O. Covered by packages/gateway/tests/verify-signature.test.ts",
      decodeJwt:
        "pure JWT/JWKS handling, no I/O of its own beyond an injected fetch. Covered by " +
        "packages/gateway/tests/auth/jwks.test.ts",
      jwksKeySet:
        "pure JWT/JWKS handling, no I/O of its own beyond an injected fetch. Covered by " +
        "packages/gateway/tests/auth/jwks.test.ts",
      verifyRs256Jwt:
        "pure JWT/JWKS handling, no I/O of its own beyond an injected fetch. Covered by " +
        "packages/gateway/tests/auth/jwks.test.ts",
      createTokenCache:
        "an in-memory cache around a caller-supplied fetch function, no I/O of its own. Covered by " +
        "packages/gateway/tests/auth/token-cache.test.ts",
      JsonRpcLineClient:
        "a JSON-RPC client over a caller-supplied child's stdio; a live run needs a real child " +
        "process. Covered by packages/gateway/tests/adapter/json-rpc-line.test.ts",
      WeixinAdapterBase:
        "the shared flow of the WeChat and WeCom adapters. Both have their own unit suites that " +
        "drive it end to end against a faked fetch; a live run needs a real Official Account or " +
        "WeCom application",
      sendErrorFromHttp:
        "a pure status -> SendResult mapping, no I/O. Covered by " +
        "packages/gateway/tests/adapter/send-error.test.ts",
      DEFAULT_WEBHOOK_MAX_BYTES:
        "a constant, no I/O. Its effect (413 past 1 MiB) is covered by " +
        "packages/gateway/tests/webhook/raw-body-capture.test.ts and the LINE and SMS webhook tests",
      createWebhookHandler:
        "a Fetch Request -> Response router with no network I/O of its own; a live run would need a " +
        "public URL the platform can reach. Covered by packages/gateway/tests/fetch-webhook-handler.test.ts",
      channelConfigReaders:
        "pure config validation, no I/O. Covered by " +
        "packages/gateway/tests/channel/channel-config-readers.test.ts and the LINE channel tests",
      reportDiagnostic:
        "writes one redacted line to stderr, no network or platform I/O. Covered by " +
        "packages/gateway/tests/diagnostics.test.ts",
      refuseUnsupportedAttachments:
        "pure check, no I/O and no platform call. Covered by " +
        "packages/gateway/tests/adapter/base.test.ts",
      refuseFileAttachment:
        "pure check of a file against a declared limit, no I/O and no platform call. Covered by " +
        "packages/gateway/tests/types/file-contract.test.ts",
      fileAttachmentSize:
        "reads a declared size, no I/O. Covered by packages/gateway/tests/types/file-contract.test.ts",
      mediaTypeAccepted:
        "pure string match, no I/O. Covered by packages/gateway/tests/types/file-contract.test.ts",
      readFileAttachment:
        "reads a caller-supplied stream into memory, no network or platform I/O. Covered by " +
        "packages/gateway/tests/types/file-contract.test.ts",
      ReconnectBackoff:
        "pure delay arithmetic with an injectable clock, no I/O. Covered by " +
        "packages/gateway/tests/runner/reconnect-backoff.test.ts and the runner reconnect tests",
      statusForDeliver:
        "pure outcomes -> status, no I/O. Covered by packages/gateway/tests/deliver-status.test.ts",
      parseFlatXml:
        "pure string -> record, no I/O. Covered by tests/weixin-xml.test.ts and by both adapters' " +
        "webhook tests",
      maskSecrets:
        "pure string masking, no I/O. Covered by packages/gateway/tests/runner-adapter-lookup.test.ts " +
        "and packages/gateway/tests/runner-connect-timeout.test.ts",
      createFileCredentialStore:
        "writes files in a local directory, no network and no platform. Covered by " +
        "packages/gateway/tests/credential-store.test.ts and the rotation test in " +
        "packages/gateway-x/tests/refresh.test.ts",
      maskShapes:
        "pure string -> string, no I/O. What a live run could add is whether a REAL credential " +
        "matches the shape, and no live test may carry one — the tests use synthetic values built " +
        "to each platform's documented format, which is the strongest form available anywhere",
      configFromEnv:
        "a pure read of an env record into config, missing names and secrets, no I/O. Covered by " +
        "packages/gateway/tests/config-from-env.test.ts",
      selectVariant:
        "a pure lookup of a descriptor variant, no I/O. Covered by " +
        "packages/gateway/tests/config-from-env.test.ts",
      isAuthenticatedSender:
        "a pure read of a descriptor's senderIdentity field, no I/O. Covered by " +
        "packages/gateway/tests/sender-identity.test.ts and the Telegram and LINE channel tests",
      CREDENTIAL_SHAPES: "a data table. A live run would read the same rows the unit tests read",
      redactSecrets:
        "reached on every handler and hook throw, so the live suites exercise it whenever one " +
        "fails — but nothing ASSERTS on it there, and an assertion would need a live credential in " +
        "the log to be meaningful. Covered instead by tests/security/redaction-wiring.test.ts, " +
        "which drives the runner end to end and asserts the secret half of a synthetic token never " +
        "reaches stderr",
      chunkText:
        "pure function, no I/O. The splitting it performs IS proven over the wire, by the five adapter suites that send past their platform's cap",
      chunkByGrapheme: "pure function, same reasoning as chunkText",
      splitFirstChunk: "pure function, same reasoning as chunkText; it is chunkText's first cut",
      renderChecklist:
        "pure function, steps -> text, no I/O. Covered by " +
        "packages/gateway/tests/delivery/progress-checklist.test.ts; the text it renders reaches " +
        "a real room through ProgressChecklist in tests/gateway-e2e.test.ts",
      inboundMessageId:
        "a pure read of the platform message id off an event, no I/O. Covered by " +
        "packages/gateway/tests/runner/checklist.test.ts, which checks the list answers the " +
        "message that started the task",
      StreamingReply:
        "it previews only on the adapters that declare streamingPreview (Telegram, Slack, " +
        "Discord), whose live suites need hosted credentials; on the Matrix server the e2e suite " +
        "boots, it sends once at finish, which is ctx.reply. Covered by " +
        "packages/gateway/tests/delivery/streaming-reply.test.ts and runner/stream-reply.test.ts, " +
        "and against each adapter's own platform calls in its tests/streaming-preview.test.ts",
      withMediaUnderstanding:
        "a handler wrapper that makes no network call; the transcribe function is the caller's. " +
        "Covered by packages/gateway/tests/runner/media-understanding.test.ts, and no adapter " +
        "but Telegram fills the audio it reads",
      deferInboundAudio:
        "called by the adapters, never by an app, so no live suite names it; the Mattermost " +
        "adapter reaches it in tests/mattermost/inbound-audio.test.ts, which reads a posted audio " +
        "file through it. Covered by packages/gateway/tests/media/inbound-audio.test.ts",
      isAudioMediaType:
        "a pure check of a media type string, no I/O. Covered by " +
        "packages/gateway/tests/media/inbound-audio.test.ts",
      createAccessPolicyHook:
        "a pre_inbound decision over an in-memory event, no network I/O. Covered by " +
        "packages/gateway/tests/hooks/access-policy.test.ts",
      createFilePairingStore:
        "reads and writes one local pairing.json, no network I/O. Covered by " +
        "packages/gateway/tests/hooks/pairing-store.test.ts",
      senderKey:
        "pure string -> string, no I/O. Covered by packages/gateway/tests/hooks/pairing-store.test.ts",
      parseChatCommand:
        "pure string -> record, no I/O. Covered by packages/gateway/tests/hooks/chat-command.test.ts",
      commandHook:
        "a pre_inbound hook that makes no network call; it only decides on the event text. " +
        "Covered by packages/gateway/tests/hooks/chat-command.test.ts",
      groupActivationHook:
        "a pre_inbound hook that makes no network call; it only decides on event.addressed. " +
        "Covered by packages/gateway/tests/hooks/group-activation.test.ts",
      helpText:
        "pure function, no I/O. Covered by packages/gateway/tests/hooks/chat-command.test.ts",
      scopedStrategy:
        "pure event -> session key, no I/O. Covered by packages/gateway/tests/session/scoped-strategy.test.ts",
      createAgentBindings:
        "pure rule matching, no I/O. Covered by packages/gateway/tests/agent-bindings.test.ts",
      bindingStrategy:
        "pure function, no I/O. Covered by packages/gateway/tests/agent-bindings.test.ts",
      toDialect:
        "pure function, no I/O — and unlike chunkText its work is NOT proven over the wire here, " +
        "because no adapter in this package calls it. That is deliberate and documented in " +
        "text/dialect.ts: translation is presentation, it depends on what was said and where it is " +
        "going at once, so the channel presenter in `loopzero` calls it and `loopzero-gateway` must " +
        "not depend on `loopzero-presenter`. No live suite HERE can drive it without inverting that " +
        "dependency. Covered by packages/gateway/tests/text/dialect.test.ts, seven cases over the " +
        "four markers and the three dialects; the proof that a real phone receives the result " +
        "belongs to whoever wires the presenter",
      channelRendering:
        "a data table of pure functions, no I/O. Like toDialect, no adapter calls it: it is handed " +
        "to loopzero-presenter's ChatPresenter by the consumer's composition root, and no live " +
        "suite here can drive that without making this repository depend on the presenter. " +
        "Covered by packages/gateway/tests/text/channel-rendering.test.ts over all ten platforms, " +
        "and by packages/gateway/tests/presentation/chat-presenter-composition.test.ts, which " +
        "drives the released ChatPresenter into an adapter's sendMessage offline",
      defaultStrategy: "pure function: event -> agent id string. No transport can disagree with it",
      SessionRouter: "delegates to a strategy function; nothing crosses a network",
      BasePlatformAdapter:
        "abstract base — every adapter suite in this package drives a concrete subclass of it",
      loadPeer:
        "loads a peer dependency and names it when absent. A live run proves the SUCCESS path, " +
        "which is the half that cannot fail interestingly; the half worth asserting is the " +
        "message a consumer sees when express is missing, and that needs the package absent — " +
        "the opposite of a live environment. Driven by both webhook-server suites, which mount a " +
        "real Express app over a real socket",
      rawBodyCapture:
        "reads the request stream before anything parses it. Every signature verification in the " +
        "live SMS and LINE suites depends on it having the exact bytes — a wrong capture fails " +
        "them all — so it is proven over the wire without being named there. The case it exists " +
        "for cannot be reached live at all: a global body parser mounted AHEAD of the router, " +
        "which is a wiring mistake in the consuming app, not a platform behaviour",
      listenerLifecycle:
        "start/stop over an HTTP listener. Nothing crosses a platform boundary — the provider is " +
        "never involved in whether OUR server is up — and the defect it was extracted for is a " +
        "restart, which both webhook-server suites drive against a real socket and which no live " +
        "run would repeat any better",
      HookExecutor:
        "constructed by GatewayRunner rather than by a consumer; its three fire points are each driven by tests/gateway-e2e.test.ts",
      GatewayConfigurationError:
        "raised from bad options at construction, before any transport exists to test against",
      createChannels:
        "pure construction, no I/O: it checks required config fields and calls each descriptor's " +
        "create, and connecting is the runner's job afterwards. A live run would add nothing a " +
        "unit cannot see. Covered by packages/gateway/tests/channel/channel-descriptor.test.ts, " +
        "and driven offline end to end through tests/unit/fixtures/channel-wiring/descriptor-wired.ts by " +
        "tests/unit/channel-wiring.test.ts",
      SeenIds:
        "an in-memory bounded set of message ids, no I/O. Every adapter that dedupes inbound " +
        "messages uses it, so the adapter suites exercise it; unit coverage is in " +
        "packages/gateway/tests/text",
      scanFences:
        "pure string scan for code-fence regions, no I/O. Used by the splitters, which the " +
        "adapter suites drive past their caps; covered by packages/gateway/tests/text",
      splitKeepingRows:
        "pure function that splits text without breaking table rows, no I/O. Covered by " +
        "packages/gateway/tests/text; nothing about it depends on a platform",
      Outbox:
        "writes a job to a caller-supplied queue and opens no connection of its own; the queue " +
        "(loopzero's PostgresJobBackend in an app) is not a platform, and this repository does " +
        "not depend on loopzero. Covered by packages/gateway/tests/delivery/outbox.test.ts",
      deliverQueued:
        "decodes a queued job and hands it to DeliveryRouter.send, which tests/gateway-e2e.test.ts " +
        "drives live; what it adds is the retry or refusal decision on a failed send, and a live " +
        "platform cannot be made to answer 429 or a refusal on demand. Covered by " +
        "packages/gateway/tests/delivery/outbox.test.ts",
      DeliveryRetryLaterError:
        "thrown by deliverQueued for a send a retry may fix (429, timeout, network); same reason " +
        "as deliverQueued. Covered by packages/gateway/tests/delivery/outbox.test.ts",
      DeliveryRefusedError:
        "thrown by deliverQueued for a send no retry can fix; same reason as deliverQueued. " +
        "Covered by packages/gateway/tests/delivery/outbox.test.ts",
    };

    const { readdir, readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");

    const core = (await import("loopzero-gateway")) as Record<string, unknown>;
    const exports = Object.keys(core).filter((name) => name !== "default");
    expect(exports.length, "no runtime exports found — was the core built?").toBeGreaterThan(0);

    const here = new URL(".", import.meta.url).pathname;
    const entries = await readdir(here, { recursive: true, withFileTypes: true });
    const sources: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
      sources.push(await readFile(join(entry.parentPath, entry.name), "utf8"));
    }
    const code = sources
      .join("\n")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/[^\n]*/g, "$1");

    const undriven = exports.filter(
      (name) => NOT_DRIVEN_LIVE[name] === undefined && !new RegExp(`\\b${name}\\b`).test(code),
    );
    expect(
      undriven,
      undriven.length === 0
        ? ""
        : `these core exports have no live coverage and no recorded reason:\n${undriven
            .map((n) => `  ${n}`)
            .join(
              "\n",
            )}\nDrive them from tests/gateway-e2e.test.ts, or add them to NOT_DRIVEN_LIVE with why.`,
    ).toEqual([]);

    // The other direction, which the sibling directory check learned to make:
    // an exemption for a symbol that no longer exists is a reason nobody can
    // check, sitting where a reader will read it as current.
    const stale = Object.keys(NOT_DRIVEN_LIVE).filter((name) => !exports.includes(name));
    expect(
      stale,
      `NOT_DRIVEN_LIVE names exports the core no longer has: ${stale.join(", ")}`,
    ).toEqual([]);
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
