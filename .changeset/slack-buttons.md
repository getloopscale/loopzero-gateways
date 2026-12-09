---
"loopzero-gateway-slack": minor
---

Both Slack adapters render buttons under a message as Block Kit `actions`, with the text in a `section` above them; `capabilities.buttons` declares URL and `callback` buttons, up to 49 rows of 25. A callback's `data` is the button's `value`, at most 2000 characters. `readSlackButtonPress(formBody)` reads a press from the `block_actions` form Slack posts to the app's interactivity URL: the data, who pressed it, the channel, the message and its thread. It checks no signature; verify the request with the signing secret first.
