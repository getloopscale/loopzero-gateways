---
"loopzero-gateway-telegram": minor
---

Receive presses of `callback` buttons. `TelegramAdapter` now sends `callback` buttons (data up to Telegram's 64 bytes, in any chat) and declares them in `capabilities.buttons` with `maxCallbackDataBytes: 64`. A press reaches the handler registered with `onButtonPress`: by itself in polling mode, and through `deliverButtonPress(parseButtonPress(update))` in webhook mode. A press from someone outside `allowedUsers` is dropped. `answerButtonPress(id, { text, alert })` answers it, returning a `SendResult` instead of throwing. `parseButtonPress` reads who pressed, the data, and the chat, topic and message of the button.
