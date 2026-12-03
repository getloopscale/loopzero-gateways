---
"loopzero-gateway-nextcloud-talk": patch
---

Render the placeholders of an inbound message from its `parameters`, as Talk's chat view does. A voice message or shared file used to reach the handler as the literal text `{file}`; it now reads `[file "<name>" (<media type>), not downloadable by this bot]`, since a bot holds only its shared secret and cannot download it. A mention such as `{mention-call1}` becomes the parameter's `name`. Braces that name no parameter are left as they are.
