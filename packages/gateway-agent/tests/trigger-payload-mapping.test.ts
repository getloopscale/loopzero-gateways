import { BasePlatformAdapter, type OutboundMessage, type SendResult } from "loopzero-gateway";
import { describe, expect, it } from "vitest";

import {
  createTrigger,
  payloadTemplate,
  type TriggerOptions,
  type TurnAgent,
} from "../src/index.js";

class FakeAdapter extends BasePlatformAdapter {
  readonly platform = "telegram" as const;
  sent: OutboundMessage[] = [];
  override async connect(): Promise<boolean> {
    return true;
  }
  override async disconnect(): Promise<void> {}
  override onInbound(): () => void {
    return () => {};
  }
  override async deliver(): Promise<"ok" | "no_handler" | "handler_threw"> {
    return "ok";
  }
  override async sendMessage(out: OutboundMessage): Promise<SendResult> {
    this.sent.push(out);
    return { ok: true, messageId: "m" };
  }
}

function setup(map: TriggerOptions["map"]) {
  const adapter = new FakeAdapter();
  const prompts: string[] = [];
  const agent: TurnAgent = {
    async send(prompt: string) {
      prompts.push(prompt);
      return {
        stream: () =>
          (async function* () {
            yield { type: "assistant", message: { content: [{ type: "text", text: "answer" }] } };
          })(),
        wait: async () => ({ status: "finished" }),
      };
    },
  };
  const trigger = createTrigger({
    name: "t",
    verify: async () => ({ ok: true }),
    deliverTo: () => ({ adapter, channelId: "1" }),
    agent: async () => ({ agent, release: () => undefined }),
    map,
  });
  const post = (body: string, headers: Record<string, string> = {}) =>
    trigger.handle(new Request("http://x/hooks/t", { method: "POST", body, headers }));
  return { adapter, prompts, trigger, post };
}

describe("a trigger with a payload mapping", () => {
  it("gives the agent the mapped text in place of the raw body, still framed as untrusted", async () => {
    const { post, trigger, prompts } = setup(
      (body) => `title: ${(JSON.parse(body) as { title: string }).title}`,
    );
    const response = await post('{"title":"Disk full","noise":"0123456789"}');
    await trigger.idle();
    expect(response.status).toBe(202);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("title: Disk full");
    expect(prompts[0]).not.toContain("0123456789");
    expect(prompts[0]).toContain("untrusted data delivered by a webhook");
  });

  it("answers 204 and starts no run when the mapping returns undefined, and a later delivery of that id still runs", async () => {
    const { post, trigger, prompts, adapter } = setup((body) =>
      body.includes("skip") ? undefined : body,
    );
    const skipped = await post('{"kind":"skip"}', { "x-delivery-id": "d1" });
    await trigger.idle();
    expect(skipped.status).toBe(204);
    expect(prompts).toHaveLength(0);
    expect(adapter.sent).toHaveLength(0);
    const kept = await post('{"kind":"keep"}', { "x-delivery-id": "d1" });
    await trigger.idle();
    expect(kept.status).toBe(202);
    expect(prompts).toHaveLength(1);
  });

  it("answers 400 and starts no run when the mapping throws", async () => {
    const { post, trigger, prompts } = setup(payloadTemplate("{{title}}"));
    const response = await post("not json");
    await trigger.idle();
    expect(response.status).toBe(400);
    expect(prompts).toHaveLength(0);
  });

  it("hands the mapping the request headers", async () => {
    const { post, trigger, prompts } = setup(
      (_body, request) => `event: ${request.headers.get("x-event") ?? "none"}`,
    );
    await post("{}", { "x-event": "push" });
    await trigger.idle();
    expect(prompts[0]).toContain("event: push");
  });
});

describe("payloadTemplate", () => {
  const render = (template: string, payload: unknown): string | undefined =>
    payloadTemplate(template)(JSON.stringify(payload), { headers: new Headers() });

  it("fills each placeholder from its path in the JSON body, through objects and array indexes", () => {
    expect(
      render("{{repository.name}}: {{commits.0.message}} by {{ sender.login }}", {
        repository: { name: "loopzero" },
        commits: [{ message: "fix the gate" }],
        sender: { login: "ada" },
      }),
    ).toBe("loopzero: fix the gate by ada");
  });

  it("renders numbers and booleans as text and an object or array as JSON", () => {
    expect(
      render("{{count}} {{ok}} {{labels}} {{owner}}", {
        count: 3,
        ok: false,
        labels: ["a", "b"],
        owner: { id: 1 },
      }),
    ).toBe('3 false ["a","b"] {"id":1}');
  });

  it("renders a path the body does not have, a null and an inherited property as nothing", () => {
    expect(
      render("[{{missing.deep}}][{{nothing}}][{{constructor}}][{{title.length}}]", {
        nothing: null,
        title: "x",
      }),
    ).toBe("[][][][]");
  });

  it("throws for a body that is not a JSON object or array", () => {
    expect(() => payloadTemplate("{{a}}")("not json", { headers: new Headers() })).toThrow(
      "not JSON",
    );
    expect(() => payloadTemplate("{{a}}")('"text"', { headers: new Headers() })).toThrow(
      "not a JSON object or array",
    );
  });

  it("refuses at creation a template with no placeholder or with a malformed one", () => {
    expect(() => payloadTemplate("no placeholder here")).toThrow("no {{path}} placeholder");
    expect(() => payloadTemplate("{{a..b}}")).toThrow("{{a..b}}");
    expect(() => payloadTemplate("{{ }}")).toThrow("{{ }}");
  });
});
