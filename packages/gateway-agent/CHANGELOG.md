# loopzero-gateway-agent

## 0.7.0

### Minor Changes

- An answer can quote the message it answers. `loopzero-gateway-whatsapp` now honours `OutboundMessage.replyTo` on the Cloud API and Baileys backends; Baileys keeps the last 200 received messages in memory and sends without a quote when the message is gone. The web backend still does not quote. `deliverText` takes `{ replyTo }`. Telegram quotes on the first part of a long answer instead of on every part.

## 0.6.0

### Minor Changes

- 25e4edd: Send cards. `OutboundMessage.card` takes a title and sections of text, fields, metric, table, image or link, and each platform draws it in its own layout: Block Kit on Slack, an Adaptive Card on Teams, embeds on Discord and HTML on Telegram. A platform without cards refuses one with `cards_unsupported`, and a card over a platform's limits is refused with `invalid_card` and the list of problems, before anything is sent. `renderCardTool` in `loopzero-gateway-agent` gives the model a tool to send one ([#18](https://github.com/getloopscale/loopzero-gateways/issues/18)). The four adapters and `loopzero-gateway-agent` now need `loopzero-gateway` 0.7.0 or later.
- The oldest supported Node is 22.19. It was 22.12.

## 0.5.0

### Minor Changes

- 0b49e01: Add `DeliveryLedger`, a record of which inbound deliveries were already handled, with an in-memory default from `createMemoryDeliveryLedger`. `createTrigger` takes it as `deliveries` (with `deliveryTtlMs`) and `RaftAdapter` as `wakes`, so a durable ledger shared across restarts makes a sender's retry run once (#14). `loopzero-gateway-agent` and `loopzero-gateway-raft` now need `loopzero-gateway` 0.6.0 or later.

## 0.4.0

### Minor Changes

- 02084a8: `createAgentHandler` takes `progressChecklist`: the turn's progress lines become the steps of one list edited in place (`ctx.checklist`), instead of a message per line. Each step marks the one before it done, and the list ends done, failed or cancelled with the turn, before the answer is sent as its own message. Without a `progress` function each tool call is a step named after the tool. The peer floor on `loopzero-gateway` is now 0.3.0, the first version with `ProgressChecklist`.

## 0.3.0

### Minor Changes

- f5d43b2: `createAgentHandler` takes `streamReply`. With it, on an adapter that declares `streamingPreview` (Telegram, Slack, Discord), the answer is shown while the model writes it: the first paragraphs are sent as one message, which is edited as more arrive and ends as the reply, `decorateReply` included. Only whole paragraphs are shown, so a rendering's `translate` never sees half a marker. When the final text does not continue the preview, the preview stays as it is and the reply is sent whole after it. Default off, so nothing changes for an app that does not ask for it.

## 0.2.0

### Minor Changes

- 414ebff: `createAgentHandler` treats a cancelled run as its own outcome. When the run reports `status: "cancelled"` (a `/stop` that called `run.cancel()`), the handler drops the partial answer, sends no `errorText`, throws no `AgentTurnError`, and reports `{ failed: false, cancelled: true }` to `onTurnEnd`. The new `cancelledText` option sets a reply for a stopped turn; by default it sends none, so the command that stopped the turn confirms the stop. Before, the user who stopped a turn was told it failed and the runner's `on_error` fired (getloopscale/loopzero-gateways#3).
- b5eb6d0: `createAgentHandler` takes `renderings`, the reply rendering for a platform `loopzero-gateway` does not know, such as one registered through `PlatformEventRegistry`. Before, the agent could not answer on such a platform at all. `deliverText` takes the rendering as an optional last argument.
- 414ebff: An `onTurnStart` that throws now fails the turn. The handler cancels the run the hook could not keep, replies `errorText`, and throws `AgentTurnError` with code `turn_start_failed` and the hook's error as its `cause` (an `AggregateError` with both errors when the cancel throws too). Before, the throw was dropped and the turn ran on with nothing able to stop it. `AgentTurnError` takes an optional `{ cause }`.

## 0.1.2

### Minor Changes

- `createAgentHandler` reads the images an event carries and sends the agent `{ text, images }`. At most 4 images of at most 5 MiB each are read; one left out, or one that cannot be read, is named in a line under the prompt. `readImages: false` sends the prompt alone and downloads nothing. `TurnAgent.send` takes `string | UserMessage`. Needs `loopzero-gateway` 0.1.1 or newer.

## 0.1.1

### Minor Changes

- `createTrigger` accepts `map`, which turns a verified delivery into the text the agent is given. A mapping that returns `undefined` skips the delivery with 204, and one that throws refuses it with 400. `payloadTemplate` builds a mapping from a `{{path.to.field}}` template over the JSON body.

## 0.6.0

### Minor Changes

- 32dc69c: `createEventRun` accepts `announce` (a masked line sent before the run) and `formatReply` (builds the delivered message from the answer and the event's attributes).

## 0.5.0

### Minor Changes

- 99fa568: New `createBroadcastGroups`: several channels answer as one conversation, with a bounded shared transcript, turns serialized per group, and the answer delivered to every other member.
- ca5aeb5: `progressFor(capabilities, overrides?)` returns an `AgentHandlerOptions.progress` function that picks how much progress to show from `capabilities.edit`, with per-event-kind overrides.
- f5f4835: New `createEventRun`: run an agent with no tools on an event that did not arrive over HTTP, frame the body with `frameUntrusted`, and deliver the summary to a chat. `createTrigger` now uses it.

## 0.4.0

### Minor Changes

- b047f80: `createAgentHandler` gains `decorateReply`, `onTurnEnd` and `onTurnStart`: append text to the single reply, observe each turn's final text, failure and usage, and reach the running turn by session.

## 0.3.2

### Patch Changes

- 6d42c80: Widen the `loopzero-sdk` peer range to `>=5.3.0 <10` so npm admits SDK 6, 7, 8 and 9.

## 0.3.1

### Patch Changes

- f573ef6: Raise the `loopzero-sdk` peer floor from `4.62.0` to `5.3.0`. Every `loopzero-presenter` the package admits (`>=0.10.0`) requires `loopzero-sdk@^5.3.0`, so an sdk below 5.3.0 installed no presenter the package accepts.

## 0.3.0

### Minor Changes

- ff830ef: Add `createChatApprover`: asks an owner in the chat to `/approve`, `/approve always` or `/deny` a tool call and waits. Silence, a failed send, an unknown conversation and a second question in the same conversation all deny; non-owners are refused; the answer commands never reach the agent. Raises the `loopzero-gateway` peer floor to 0.19.0 for `parseChatCommand`.
- fb0519b: Add `createAgentHandler`, which answers a channel message with one SDK agent turn: exactly one reply (the answer, a no-answer text, or an error text), secrets masked across streamed frames, an optional ack reaction, and a typed `AgentTurnError` thrown after a failed turn so `on_error` hooks fire.
- f8c3b1d: Add `createTrigger`, which runs an agent on a signed webhook and posts the answer to a channel (401 on a bad signature, 400 for an oversized delivery id, 503 while the reply adapter is down, 200 for a repeated id, 202 while the run goes on in the background), and `frameUntrusted`, which wraps untrusted text in a tag with a forged closing tag escaped.

### Patch Changes

- b28c508: Raise the `loopzero-sdk` peer floor from `2.18.0` to `4.62.0`: `loopzero-sdk@2.18.0` publishes declarations that reference names it never defines, so a consumer at the old floor failed declaration checking (#584).

## 0.2.0

### Minor Changes

- 46e9a65: Add `gatewayDeliverPort` and `parseChannelTarget`: adapt gateway adapters to a scheduler's deliver port, masking secrets and rendering the text for the platform.

## 0.1.0

### Minor Changes

- 31e8f4b: First release: `runAgentText` runs one SDK agent turn to text with tool results framed as untrusted data, and `deliverText` renders text for the adapter's platform and sends it, resolving a short failure code instead of an error message.
