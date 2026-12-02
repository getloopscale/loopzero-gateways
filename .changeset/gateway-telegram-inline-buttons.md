---
"loopzero-gateway-telegram": minor
---

Send `OutboundMessage.buttons` as an inline keyboard: URL buttons, and `web_app` buttons that open a Telegram Mini App in a private chat. The keyboard goes on the last part of a split text and is kept by an edit. A `web_app` button in a group, a `callback` button (the adapter does not receive `callback_query` yet) and buttons with attachments are refused as `buttons_unsupported`; a blank label, a URL that is not absolute or a `web_app` URL that is not HTTPS as `invalid_buttons`, all before any request. `capabilities.buttons` is `{ actionKinds: ["url", "web_app"] }` (#4).
