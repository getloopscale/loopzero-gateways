// Public API for loopzero-gateway-matrix (ADRs D413-D421).

export { MatrixAdapter } from "./adapter.js";
export { AliasCache } from "./alias.js";
export {
  AttachmentDecryptionError,
  type EncryptedFile,
  type EncryptedFileKey,
} from "./attachment-crypto.js";
export { matrixChannel } from "./channel.js";
export {
  EncryptionStoreNotInstalledError,
  type MatrixEncryptionOptions,
} from "./encryption.js";
export { ConfigurationError, EncryptedRoomError, SDKNotInstalledError } from "./errors.js";
export { MatrixMediaError, MediaReadError } from "./media.js";
export { matrixEventToMessageEvent } from "./normalize.js";
export type { MediaReadSource } from "./read-files.js";
export { detectChannelType } from "./room-state.js";
export type {
  DecryptedEventSource,
  MatrixClientLike,
  SyncFilterOpts,
  TimelineSubscription,
} from "./sync.js";
export {
  shouldDispatchSyncEvent,
  subscribeToDecryptedEvents,
  subscribeToTimeline,
} from "./sync.js";
export type {
  MatrixAdapterOptions,
  MatrixEventLike,
  MatrixRoomLike,
} from "./types.js";
