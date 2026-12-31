# Protocol compatibility

Every relay reports its kernel version in `GET /v1/server`:

```json
{"protocol": 1, "kernel": "1.1", "features": ["..."]}
```

`pairlobby doctor` prints it next to the CLI's own.

## The kernel version

`major.minor`, set in `packages/protocol/src/kernel.ts`.

- **Major** is the protocol version (`PROTOCOL_VERSION`). A new major is a breaking change: old clients and relays stop talking to new ones.
- **Minor** goes up with every change a client or relay can see on the wire: a new route, field, event type, feature flag or limit, or a change in what an existing one means.
- Package versions are separate. A CLI-only release does not move the kernel.

## Kernel 1.1

A desktop relay advertising `network-account-join` includes a `networkRelayId`. A client can supply a single-use `x-pairlobby-network-ticket` on room creation, local listing and local join. Only a verified request can list the creator’s private rooms. Clients without a ticket see the previous public and protected results. Older relays continue to accept ordinary invitations.

Hosted relays can advertise `owner-invite-required` to support `sameAccountJoin: false` at creation. A client requiring that setting must check for support before creating a room.

## What is supported

- A client works with a relay one kernel minor behind or ahead of it.
- Within a major, a change is additive. A new field is optional, a new behaviour is announced by a `features` entry, and a client checks for it before using it.
- Today's client still reads the responses of relays on the two previous minors.
- A deployment runs at most one minor behind `master`. Deploy it before merging another protocol change.

## Checks

| Check | Where | Fails when |
|---|---|---|
| `node scripts/protocol-compat.mjs` | CI on every PR | `@pairlobby/protocol` declarations changed and the kernel did not |
| `packages/protocol/tests/kernel.test.ts` | `npm test` | a response recorded under the current or two previous kernels no longer parses |
| `node scripts/protocol-compat.mjs --deployments URL...` | CI, when the `KERNEL_DEPLOYMENTS` variable lists relay URLs | a deployment is more than one minor behind, on another major, or reports no kernel |

## Changing the protocol

```sh
# 1. Raise KERNEL_MINOR in packages/protocol/src/kernel.ts
npm run build
node scripts/protocol-compat.mjs --record
```

`--record` writes `fixtures/compat/surface.json` and `fixtures/compat/kernel-<version>.json` (responses from a short session against a throwaway relay), and removes fixtures older than the two previous kernels. Commit all of them.

If the declarations changed but nothing on the wire did (a type moved, a TypeScript upgrade), run `--record --same-kernel` and say why in the pull request.
