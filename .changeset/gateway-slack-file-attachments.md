---
"loopzero-gateway-slack": minor
---

Send images, audio and `file` attachments through Slack's external upload flow (`files.getUploadURLExternal`, an upload `POST`, then one `files.completeUploadExternal` in the channel or thread), up to 1 GB a file; this needs the `files:write` scope. Text that fits one message becomes the share's `initial_comment`. A message with files (`file_share`) is now delivered, with its images as `event.images` and its other files as `event.files`, read on demand with the bot token (`files:read`) from `files.slack.com` only. New `fetch` option for tests. `file_upload_size_restricted` answers `attachment_too_large`, and blocked file types or disabled uploads answer `attachments_unsupported`.
