# loopzero-gateway-agent

The glue between a LoopZero SDK agent and `loopzero-gateway` channels: run one turn to text, and
send text to a channel rendered for its platform. Peer dependencies: `loopzero-gateway`,
`loopzero-presenter`, `loopzero-sdk`.

## `runAgentText(agent, prompt, options?)`

Sends `prompt`, reads the stream through the presenter's `fromSdkMessage`, and concatenates the text.
Every send carries `toolResultGuard: { delimit: true }` (tool results reach the model framed as
data), merged over `options.sendOptions`.

```ts
const result = await runAgentText(agent, "What is on my calendar?");
if (result.ok) console.log(result.text);
else console.error(result.failure); // SDK error code, stream error code, or "no error code"
```

The turn failed when `wait()` reports `status: "error"` or the stream carried an error, even if
`wait()` says it finished. `text` holds whatever was streamed before the failure. `agent` is any
object matching `TurnAgent`, so tests can pass a fake.

## `deliverText(adapter, channelId, text)`

Renders `text` with `ChatPresenter` and `channelRendering(adapter.platform)`, then sends it with
`adapter.sendMessage`. Resolves `undefined` on success, or a short failure code: the adapter's refusal
code, or the thrown error's name. It never returns an error message or an id.

```ts
const failure = await deliverText(adapter, "C123", result.text);
```

## `createAgentHandler(options)`

Turns an SDK agent into a `GatewayHandler`: one agent turn per message and exactly one reply,
rendered with `ChatPresenter` and `channelRendering(event.platform)`. An empty answer replies
`noAnswerText` ("I could not come up with an answer to that."). A failed turn replies `errorText`
once and then throws `AgentTurnError` (`platform` and SDK `code`, no prompt text), so `on_error`
hooks fire. The lease from `agentFor` is always released. Values in `secrets` are masked from the
streamed text, including a value split across frames, and again from the final text. The handler
starts no typing indicator: `GatewayRunner` already shows and renews one.

When the event carries `images`, the handler reads them and sends the agent `{ text, images }`, the
structured message `Agent.send` of `loopzero-sdk` takes, with each image as base64. It reads at most
`MAX_INBOUND_IMAGES` (4) images of at most `MAX_INBOUND_IMAGE_BYTES` (5 MiB) each. An image past
either bound, or one whose `read()` rejects, is left out and named in a bracketed line under the
prompt, so the model can say what it did not see. Pass `readImages: false` for a model that takes
no image input: the prompt goes alone and nothing is downloaded.
`ackEmoji` reacts through `GatewayContext.react` when the context has one (a gateway release that adds it; the 0.20.x context has none). Otherwise pass `adapters` (the list you give `GatewayRunner`) and the reaction goes through the adapter for the event's platform. With neither path the reaction is skipped, a warning naming the gateway version is logged once, and the turn still runs and replies.

`streamReply: true` shows the answer while the model writes it, on an adapter that declares
`streamingPreview` (Telegram, Slack and Discord do). The first paragraphs go out as one message, and
that message is edited as more paragraphs arrive, through `ctx.stream()`. It ends as the reply,
`decorateReply` included, so the person never gets a second copy. Only whole paragraphs are shown,
because a rendering such as Telegram's drops `**` markers and could not do that to half a word. When
the final text does not continue what was shown, for example a `decorateReply` that writes above
the answer, the preview stays as it is and the reply is sent whole after it. A failed or cancelled
turn leaves the preview as it stood. On any other adapter the reply is sent once, as without the
option. It reads the SDK's `onDelta` updates; an `onDelta` you pass in `sendOptions` still runs.

`progressChecklist` shows the turn's progress as one list edited in place, through
`ctx.checklist()`, instead of a message per progress line. Each line becomes a step, the step
before it is marked done, and the list ends done, failed or cancelled with the turn, before the
answer goes out as its own message. Without a `progress` function, each tool call is a step named
after the tool. Pass `{ title, showAfterMs }` to put a line above the steps and to keep a quick
turn from showing a list at all. On an adapter that cannot edit no progress is shown. Needs
`loopzero-gateway` 0.3.0.

Around the turn:

- `decorateReply(reply, outcome)` returns the text to send, for example with a usage footer
  (`outcome.usage`). It goes out in the same single reply and is masked again. A throw sends the
  undecorated reply. It runs for successful turns only.
- `onTurnEnd(event, outcome)` runs once per turn, after the reply attempt, with
  `{ text, failed, cancelled?, code?, usage? }`. `failed` is true for an errored run, an
  unexpected error, or a refused reply. A run that was cancelled (a `/stop`) reports
  `cancelled: true` and `failed: false`: the partial answer is dropped, no `errorText` is sent and
  no `AgentTurnError` is thrown. `cancelledText` sets a reply for that case; there is none by
  default. Errors `onTurnEnd` throws are ignored.
- `onTurnStart(event, { agent, run })` runs once the run has started. Keep the turn in your own
  registry under the session key (`router.sessionKey(event)`) and a later message for the same
  session can call `run.cancel()` or your SDK's steering on `agent`. Return an unregister function;
  it runs when the turn ends. Delete only if the entry is still yours, since a newer turn on the
  same session may have replaced it.
  If `onTurnStart` throws, the turn cannot be stopped later, so the handler cancels the run, replies
  `errorText` and throws `AgentTurnError` with code `turn_start_failed` and the error as `cause`.

```ts
const running = new Map<string, RunningTurn>();
createAgentHandler({
  agentFor,
  onTurnStart: (event, turn) => {
    const key = router.sessionKey(event);
    running.set(key, turn);
    return () => {
      if (running.get(key) === turn) running.delete(key);
    };
  },
  decorateReply: (reply, { usage }) => `${reply}\n\n(${usage?.outputTokens ?? "?"} tokens)`,
});
```

```ts
const runner = new GatewayRunner({
  adapters: [telegram],
  secrets: [apiKey],
  handler: createAgentHandler({
    agentFor: async (event) => {
      const agent = await registry.agentFor(router.sessionKey(event));
      return { agent, release: () => registry.release(agent) };
    },
    adapters: [telegram],
    ackEmoji: "eyes", // best effort; a failing reaction never fails the turn
    secrets: [apiKey],
    progress: (output) => (output.type === "tool-call" ? `Running ${output.name}…` : undefined),
  }),
});
```

## `renderCardTool({ reply, name? })`

A tool the model calls to send a card: a title and sections of text, fields, one metric, a table, an
image or a link button, shown in each platform's own layout. `agentFor` receives the runner's context as
its second argument, so the tool answers the same conversation:

```ts
createAgentHandler({
  agentFor: async (event, context) => {
    const tools = [renderCardTool({ reply: context.reply })];
    const agent = await Agent.create({ ...agentOptions, tools });
    return { agent, release: () => agent.dispose() };
  },
});
```

A card that is malformed or over the platform's limits is not sent. The model gets
`{ sent: false, problems: [...] }`, with every problem, to fix it and call again. On a platform without
cards it is told to answer in text. The tool does not mask `secrets` in what the model writes on a card.

## `gatewayDeliverPort(adapters, options?)` and `parseChannelTarget(spec)`

`gatewayDeliverPort` adapts gateway adapters to the `DeliverPort` of the `loopzero-agents` scheduler. `adapters` is read on every send, so a platform that connects later is reached. The text is masked with `options.secrets`, rendered for the platform and sent to the channel as a group. A failure is `{ ok: false, error: { code } }`: `not_started` (no adapter for the platform), the adapter's refusal code, or `adapter_threw`.

`parseChannelTarget("<platform>:<channelId>")` splits at the first colon (Matrix room ids keep theirs) and throws `GatewayConfigurationError` with code `invalid_channel_target` when a part is missing.

```ts
import { createScheduler } from "loopzero-agents/tools";
import { gatewayDeliverPort, parseChannelTarget } from "loopzero-gateway-agent";

// The adapters you pass to GatewayRunner; the list is read on every send.
const adapters = [slackAdapter, telegramAdapter];

const deliver = gatewayDeliverPort(() => adapters, { secrets: [process.env.API_KEY ?? ""] });
const scheduler = createScheduler({ store, run, deliver });

// A schedule line reads "0 9 * * * slack:C0123"; split its target with:
const target = parseChannelTarget("slack:C0123"); // { platform: "slack", channelId: "C0123" }
```

## `createTrigger(options)` and `frameUntrusted(tag, body, attributes?)`

`createTrigger` runs a fresh agent on each signed webhook and sends the answer to a channel. `handle(request)` answers 401 for a bad signature (the body is not read), 400 for a delivery id over 256 chars, 503 while the reply adapter is not started (the id is not remembered, so the sender's retry runs), 200 for a delivery id seen before (the last `rememberDeliveries`, default 1000, are kept), and otherwise 202 at once while the run continues in the background. The prompt is `instructions`, a fixed untrusted-data notice, then the body framed by `frameUntrusted("payload", body)`, which escapes a forged closing tag. A failed run or undelivered reply is written as one line holding a code only. `idle()` resolves when every started run has ended. `verify` takes any function of loopzero's `VerifyFn` shape, so this package does not depend on `loopzero`.

```ts
import { github } from "loopzero/server/webhook";
import { createTrigger } from "loopzero-gateway-agent";

const trigger = createTrigger({
  name: "github",
  verify: github({ secret: process.env.GITHUB_WEBHOOK_SECRET ?? "" }),
  dedupeHeader: "x-github-delivery",
  instructions: "Summarise this GitHub event in two sentences.",
  deliverTo: () => ({ adapter: slackAdapter, channelId: "C0123" }),
  agent: async () => {
    const agent = await registry.agentFor("github-trigger");
    return { agent, release: () => registry.release(agent) };
  },
  secrets: [apiKey],
  write: (line) => console.error(line),
});

// In your host's route for /hooks/github:
//   return trigger.handle(request);
await trigger.idle(); // on shutdown
```

### Mapping the payload

By default the agent is given the raw body. `map` replaces it with a text of your own, so the agent reads the three fields that matter in place of a 40 KB payload. `payloadTemplate` builds one from a template: each `{{path.to.field}}` is filled from the JSON body, `.` steps into an object key or an array index, an object or array is written as JSON, and a missing field as nothing.

```ts
import { createTrigger, payloadTemplate } from "loopzero-gateway-agent";

const trigger = createTrigger({
  // ...
  map: payloadTemplate("{{repository.full_name}}: {{head_commit.message}} by {{sender.login}}"),
});
```

`map` can also be a function `(body, { headers }) => string | undefined`. Returning `undefined` skips the delivery: `handle` answers 204, no run starts and the delivery id is not remembered. A throw, such as `payloadTemplate` meeting a body that is not JSON, answers 400. The mapped text is still the sender's data and is framed as untrusted like the raw body.

### `createEventRun(options)`

The part of `createTrigger` after verification, for an event that did not arrive over HTTP (inbox mail, an MCP event). `run(body, attributes?)` frames the body with `frameUntrusted(frameTag, body, attributes)` (default tag `event`), runs one turn of a fresh agent, masks `secrets` and sends one message to `deliverTo()`, read when the run starts. Optional `formatReply(answer, attributes)` builds that message (e.g. heads it with the sender) and `announce(attributes)` returns a line sent, masked, before the run starts (also when the run later fails; `undefined` sends nothing). It resolves when that run has ended and never rejects; a failure, or an undefined adapter, is written as one line holding a code. `idle()` resolves once every started run, including its lease release, has ended. The package cannot check the agent: `agent()` must return one configured without tools.

```ts
const mail = createEventRun({
  name: "inbox",
  frameTag: "email",
  instructions: "Summarise this email in two sentences.",
  formatReply: (answer, attributes) => `E-mail from ${attributes?.from}:\n${answer}`,
  deliverTo: () => ({ adapter: telegramAdapter, channelId: "42" }),
  agent: async () => ({ agent, release: async () => {} }),
});
void mail.run(body, { from: sender });
await mail.idle(); // on shutdown
```

## `createChatApprover(options)`

Asks an owner in the chat to approve a tool call and waits for `/approve`, `/approve always` or `/deny`.
`ask` resolves `deny` when no message was seen in the conversation, when a question is already pending
there, when `send` throws, and after `timeoutMs` (default 120 s). Only an owner's answer counts; a
non-owner is told "Only an owner can do that." and the question stays open. The hook blocks the three
commands in every case. Register it before the agent handler, and use the same key in `conversationOf`
and `ask`.

```ts
import { PermissionEngine, PermissionPlugin } from "loopzero-sdk";

const approver = createChatApprover({
  conversationOf: (event) => router.sessionKey(event),
  isOwner: (event) => owners.has(`${event.platform}:${event.sender.id}`),
  send: async (event, text) => {
    const result = await adapterFor(event.platform).sendMessage({ channel: event.channel, text });
    // sendMessage reports failure in its result; throw so the question resolves as a deny.
    if (!result.ok) throw new Error(result.error?.message ?? "send failed");
  },
});

// GatewayRunner({ hooks: [approver.hook], handler, ... })

// Build the permission plugin for one conversation, so the key is explicit.
function permissionPluginFor(conversation: string, engine: PermissionEngine) {
  return PermissionPlugin.create(engine, {
    canUseTool: async (toolName, input) => {
      const { answer } = await approver.ask(conversation, `${toolName} ${JSON.stringify(input)}`);
      return answer === "deny"
        ? { behavior: "deny", message: "Not approved in chat." }
        : { behavior: "allow" };
    },
  });
}
```

`canUseTool` is only consulted when the permission engine's verdict is `ask`. `/approve always`
answers `always`; remembering it (for example by adding an allow rule to the engine) is up to the app.

## `progressFor(capabilities, overrides?)`

Returns a function for `createAgentHandler`'s `progress` option. The amount of progress comes from `capabilities.edit`: an adapter that can edit a message shows a line per tool call, one that cannot shows none. Reasoning and status lines are off by default.

```ts
createAgentHandler({ ..., progress: progressFor(adapter.capabilities, { reasoning: true }) });
```

`overrides` takes a boolean per event kind (`"tool-call"`, `reasoning`, `status`) and wins over the derived default. Note that `createAgentHandler` sends each line as its own reply; `edit` only decides how many lines are shown.

## `createBroadcastGroups(configs)`

Answers several channels as one conversation (for example Slack and Telegram). Each config has
an `id`, `members` (`{ adapter, channelId, channelType? }`) and optional `maxTurns` (default 10)
and `maxChars` (default 4000) bounds on the shared transcript. A channel may be in one group only.

```ts
const groups = createBroadcastGroups([{ id: "team", members: [{ adapter: slack, channelId: "C1" }, { adapter: telegram, channelId: "42" }] }]);
const handler = groups.wrap(createAgentHandler({ agentFor, prompt: groups.prompt, onTurnEnd: groups.onTurnEnd }));
```

Turns of one group run one after the other. A successful answer is sent to the group's other
channels (best effort; one failed delivery does not stop the rest). Failed turns are neither
recorded nor forwarded. The transcript is in memory and starts empty after a restart. If you
already use `prompt` or `onTurnEnd`, call the group's functions from yours.
