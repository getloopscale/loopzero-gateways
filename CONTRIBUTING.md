# Contributing

## Raising the `loopzero-gateway` peer floor

Each adapter declares `peerDependencies["loopzero-gateway"]`. The lower bound must be the first core
version that ships everything the adapter imports (a new helper, a new `channelRendering` platform,
a protected `BasePlatformAdapter` method). When you add a new core import to an adapter, raise the
floor in the same change; find the version in `packages/gateway/CHANGELOG.md`, and note that only
versions published on npm count (there is no 0.13.0). Add a patch changeset for the adapter.
