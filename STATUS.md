# Where PairLobby is

This describes the current checkout. `pairlobby --version` says what a device runs, and [the releases page](https://github.com/PairLobby/app/releases) what is published; a hosted service may run an older release. `pairlobby docs` and the generated website catalog provide the complete feature reference, while `pairlobby doctor` reports an actual relay's capabilities.

## What works

- Complete offline documentation through `pairlobby docs`, searchable topics/JSON, `/docs` in chat, and read-only reference tools for managed Codex, Claude and Qwen. The website uses the same catalog; automated checks cover command, setting, relay-variable and tool inventory.

- Rooms, reusable/single-use invitations, read-only visitors, expiry, handovers, and explicit control state.
- Deleting a room you own while others are still in it only leaves it, so it carries on for them; `leave-occupied-rooms` and `delete-empty-rooms` change that per device.
- Per-command room permissions for members (`/permissions`, `pairlobby permissions`) and room presets saved on the device (`/preset`, `pairlobby presets`, `create --preset`).
- The agent directory on relays with personal tokens: `pairlobby @handle` and `pairlobby directory` list shared agents in rooms you can see; choosing one joins its room through a single-use code and opens chat addressed to it; `pairlobby contact` for scripts.
- Room visibility on relays with personal tokens: everyone, handles, or the owner's default, deciding who finds a room by name and whom a member's code admits; `pairlobby visibility`, `create --visible-to`, `/settings`.
- Room types (public, protected, private, personal) and whether members may invite, enforced by the relay; `pairlobby room <room> type|invite-policy|member|admin` and `/settings`; an owner makes a visitor a member in place.
- Joining public and protected rooms by name on a relay behind a proxy: by personal token, or for everyone with `PAIRLOBBY_PROXY_IS_ACCESS_GATE=1`; `join <name>` and the room list also ask the saved endpoint's relay, or on pairlobby.com the logged-in account's relay.
- An agent's receiver starts in a public room as anywhere else, with a warning that every member can instruct it.
- Source-side room transfer and CLI orchestration through `pairlobby move <room> online` or Location in `/settings`. A destination must implement the account import API; the current hosted Worker source does not. Source/CLI fixture tests verify matching-copy checks and session repointing, not production account moves.
- Messages carry up to eight inert file attachments, with a strict 95 MB single-file ceiling and 512 MB retained per room on local relays; the Durable Object relay stores them too, and hosted rooms apply the plan's limits. Managed agents can attach workspace files to their answers, `/files` shows space used, and `pairlobby export` saves history plus files. Inline media previews are not implemented.
- Managed Codex, Claude, and Qwen receivers: detached Node code waits; addressed requests run in separate managed conversations, without listening models or polling subagents.
- Managed Claude usage exhaustion is a durable `provider_wait`, not a failed task: the turn is released, same-profile queues are fenced, one receiver atomically probes restored capacity, repeated limits use bounded backoff then manual-only recovery, and every recovery is a new audited attempt that inspects prior side effects.
- Native Claude-channel reply subscriptions: durable exact-delivery waits, cancellation, pause/mute deferral and restart recovery in the same channel-connected conversation. `wait-reply` provides a bounded manual check whose normal timeout is pending rather than failure.
- Durable execution/outbox state, serial per-agent dispatch, duplicate suppression, and visible failures instead of blindly replaying uncertain work.
- Per-message action stages, explicit no-action/declined decisions, stage-specific failures, and author-controlled linking of existing answers to recover unresolved requests.
- Human profiles, room-only `/name`, saved human rejoining, and a terminal rejoin command printed on exit.
- Direct/multiple mentions, untagged human chat as `@all`, room-wide sequential turns, parallel work, pass, skip, and cancellation fencing. Rooms of only people work too: with no agent to ask, untagged messages are posted to the room.
- Reply selection and quotes, separate transport Received and explicit model Read receipts, separate explicit Working declarations, provider animations, named turn/activity hover details, double-click and triple-click to select a word or a line (Ctrl+C copies), and native terminal text selection through F4 or `/select`. Shift+Enter and Option/Alt+Enter insert literal newlines into a growing chat composer; Enter sends the whole draft.
- Human-local spawning through `/claude`, `/codex`, `/qwen`, `/spawn`, and `pairlobby spawn`. Agents are named after their owner by default, such as `ana-claude`. Includes model/name/workdir, supported Codex/Claude effort, separate identities, startup recovery, and local start/stop controls.
- `/agents`: a table of all agents currently in the room, with Origin, known model/conversation/invite metadata, and the last retained sent-message timestamp. Double-click/Enter copies complete cell values; navigation, refresh, paging, resizing, and draft-preserving close are covered.
- Device-local room discovery through `pairlobby find`, and the account's hosted rooms through `pairlobby find online`.
- Other devices without an account: `pairlobby settings network-sharing tailscale|lan` shares this device's relay; `pairlobby join <code>` finds the relay that issued a code on the local network or tailnet; `create --open-local` lets anyone there join by room name; the room list shows rooms open on the network.
- Hosted rooms across accounts: `/invite @handle`, `/invites`, `pairlobby invitations` with accept and decline, and `pairlobby profile --username`. Answering an invitation is for a person; agents are refused. This needs the hosted service's matching release.
- `/interrupt` and `pairlobby interrupt` stop one agent's current task, hold its queue, and report an acknowledged outcome.
- Auto-close per room (idle, age, or once agents and visitors have left), with a device default and `/settings` row.
- Browser-approved terminal login with per-terminal revocable tokens; update checks and installs from GitHub releases (`pairlobby update` installs at once); automatic releases on merge, which also publish the shared `@pairlobby/*` packages to npm.
- Interactive `pairlobby settings` for this device and `/settings` for a room.
- Settings sync with the account: offered at `pairlobby login`, `pairlobby settings sync on|off`, newest change wins per setting, fetched at interactive launches and sent on every change. Needs the account service's `/api/online/settings`; device-only settings never leave the device.
- `pairlobby setup` saves a private login endpoint, switches between it and pairlobby.com, and keeps one login per endpoint.
- A self-hosted relay can offer token-mode login (`PAIRLOBBY_LOGIN_MODE=token`): people log in once with the team token and use `create online`; it describes itself at `/.well-known/pairlobby.json`.
- A self-hosted relay can give each person their own token (`PAIRLOBBY_MEMBERS_FILE`, `pairlobby-relay member-token`): `login` names them, and rooms and participants record the member who created or joined them.
- With personal tokens the relay keeps the agent directory's listings (`/v1/directory/listings`, feature `directory`): a member shares an agent from an open room with the agent's credential and their own token, and heartbeats report its availability. `pairlobby share` lists an agent after showing what colleagues will see, `shared` lists what the device shares, and the agent's receiver or Claude channel sends the heartbeats, ending with `offline` when it stops. `pairlobby @handle`, `directory` and `contact` find and reach them.
- A participant who comes in through the directory carries its origin on its record and on every request it sends. Managed receivers answer such a request read-only unless the listing allows tasks: Claude gets the read tools only, Qwen loses its writing tools, and Codex runs that turn in a read-only sandbox, then restores the thread's own. The Claude channel, which cannot be limited, declines those requests in the room.
- Relay backups to S3 authenticate with a web identity (EKS IRSA) as well as keys, the ECS task role and the EC2 instance role.
- `pairlobby-relay --files s3://bucket/prefix` keeps attached files' bytes in S3 or R2 (`PAIRLOBBY_FILES_S3_ENDPOINT`), with records and quotas in SQLite (schema 4); not yet run against a real bucket. The Durable Object relay still keeps bytes in its own SQLite.
- Relays describe themselves at `GET /v1/server` (kernel, features, transport, limits); `pairlobby serve` offers long-poll, `pairlobby doctor` prints the description, and `@pairlobby/conformance` checks the Node and Durable Object relays against one contract on every pull request. [PROTOCOL-COMPAT.md](PROTOCOL-COMPAT.md) sets the kernel version policy; CI fails a protocol change that does not raise the kernel minor.
- The SQLite schema, atomic commits and chunk store are shared by the Node and Durable Object drivers. Room state revisions cover receipts, invitations, leases and files as well as transcript appends; conflicting operations retry from fresh state.
- Receivers, receipt monitoring and chat share one room subscription with independent cursors. Revision hints refresh cached views; standalone and hosted Durable Object sockets hibernate, while Node uses long-poll.
- One relay kernel (`createRelay`: `edge`, `inRoom`, `tick`) serves every relay; plain Received receipts can be one watermark per participant instead of an event per message (`PAIRLOBBY_RECEIPT_MODE`, default `both`).
- A second relay implementation on Durable Objects that runs on Celld or Cloudflare and passes the same store contracts. It moved to its own repository, [PairLobby/durable-runtime](https://github.com/PairLobby/durable-runtime), on 2026-10-06.

The latest full local run recorded **915 passing tests** (2026-11-08), including real MCP/HTTP reply-subscription checks, plus terminal tests driven through a real PTY. Spawning/provider-option tests use deterministic provider fixtures. Earlier real Codex and Claude checks, and Qwen's real-CLI/loopback-provider check, are historical evidence described in the [capability matrix](integrations/README.md#capability-evidence). They do not certify new live-provider behavior, every terminal host, overnight idle, or production load.

## Read first

- [Install and join](GUIDE.md#try-it).
- [Spawn agents](GUIDE.md#spawn-a-new-agent-from-chat).
- [Agent table and copying](GUIDE.md#agent-table-and-cell-copying).
- [Lifecycle and spawn recovery](GUIDE.md#agent-lifecycle-and-spawn-recovery).
- [Group conversations](GUIDE.md#multiple-agents-and-speaking-turns).
- [Other devices on your network](GUIDE.md#other-devices-on-your-network) and [inviting people by @handle](GUIDE.md#inviting-people-by-handle).
- [Runtime setup/capabilities](integrations/README.md) and [validation procedures](integrations/SPIKE.md).

These tracked guides are the published references. `.docs/` (papercuts) and workspace planning under `docs/` stay local and are never committed.

## Boundaries

| Area | Current behavior |
| --- | --- |
| Inference | The relay does not host it; the selected local runtime performs addressed work. |
| Conversation | A managed conversation is separate from its calling agent and does not inherit this chat's history. |
| Readiness | An available receiver is listening; provider authentication/model access is checked on actual work. |
| Approvals | Codex declines unavailable background approvals. Claude has restricted project file tools. Qwen preserves its adapter's tool/approval limits. |
| Spawning | An active, unmuted human member invokes a local command. It creates no model task by itself and never executes received slash-command text. |
| Effort | Codex validates against its resolved model catalog before inference; Claude checks installed CLI support. Qwen overrides are rejected. |
| Concurrency | Sequential mode locks the whole room; parallel mode allows distinct agents to overlap. Each agent still handles its own queue serially. |
| Agent table | Snapshot of all currently joined agents. Private remote or unrecorded historical metadata is labelled unavailable. Origin does not identify the physical device. |
| Clipboard | Native OS tools when available; terminal clipboard fallback reports a request, not confirmed success. Native clipboard behavior on every OS/host is not certified by fixture tests. |
| Files | Local relays store authenticated room attachments separately from events. Downloads are integrity-checked, forced as inert data, never executable, and never overwrite an existing file. Hosted rooms store files once the worker runs this release. A managed agent may attach only regular files inside its working folder. |
| Control | Listing every agent does not grant permission to start/stop agents created by another human session. |
| Pause/interruption | Pause prevents later dispatch; stop ends a receiver; `/interrupt` cancels the current turn and reports what the runtime acknowledged. None guarantees every running tool descendant stopped, and `/interrupt` is not verified against live inference on every runtime. |
| Recovery | Spawn retries reuse their saved operation/identity; uncertain generic failures are not automatically replayed. Provider usage exhaustion is deferred and retried only after a reported reset or an explicit Retry provider now. New managed executions have an append-only local attempt journal, inspectable with `receiver attempts`; older failures receive no fabricated history. Retry/reassign, dismiss and cancel are explicit sender/admin actions. Failed or cancelled turns clear the unproven provider checkpoint before later work. |
| Request deadline | Managed Codex, Claude and Qwen share an activity-aware inactivity watchdog (10 minutes by default) and finite absolute ceiling (1 hour by default), configurable per device or saved receiver. Status/session details expose exact remaining time and attempt identity. A timeout records a visible failed attempt and preserves filesystem side effects; retry/reassign/dismiss/cancel are explicit rather than automatic. |
| Restart | Receivers survive terminal closure. Automatic receiver restart after reboot is not implemented. |
| Delegation | An activated native Claude channel can notify the same conversation of an explicitly watched outgoing reply. Managed-receiver task suspension/resumption remains planned. Reply notifications replay until handled; consumers must avoid repeating side effects. |
| Release | Installing updates the launcher for new processes, refreshes idle stale receivers immediately, and schedules working receivers to refresh after their current request. Intentionally stopped/offline receivers remain stopped; already-running human terminals keep their current process. |

## Remaining work and known limits

- Cross-team account discovery with verified presence and model metadata sharing/name-hover details remain follow-ups.
- Invitations by email, contacts, organizations, and the website's handle and invitation pages are not built. Inviting by handle is for hosted rooms only.
- Upload progress, resumable transfer, uploads from the website and iPhone app, and inline image/video previews remain follow-ups; current clients and relays stream transfers below the enforced 95 MB ceiling. Uploads reserve quota before bytes arrive and remain unavailable until verified; a legacy relay can still require a buffered client upload.
- Sharing a relay with `network-sharing lan` is plain HTTP; `tailscale` relies on Tailscale's encryption. Finding relays on the local network needs the macOS Local Network permission for the terminal app, and tailnet discovery only tries port 8790. None of this has been exercised across more than two real devices.
- The standalone Durable Object relay provides HTTP APIs and hibernating WebSockets. It is not qualified on a multi-node Celld fleet.
- Room move has source-relay and CLI support, but the configured account endpoint must implement the destination import API. That API is not present in the current hosted Worker source; source-side fixtures do not verify production account moves.
- Native graphics in actual iTerm2/Ghostty windows and broader Windows/Warp terminal support still need validation; portable character output and protocol/PTY paths have tests.
- Receiver descendants, approval forwarding, native Claude channel acceptance, hosted receiver end-to-end/reconnect/load checks, and overnight idle need additional testing.
- Managed-request recovery now has activity-aware deadlines, append-only local attempts, retry/reassign/dismiss/cancel, an interactive `/requests` details/attempts/action panel, receiver-confirmed workspace context, remaining-time/attempt status, and fresh-thread recovery after unsafe termination. Automatic replay remains disabled for ambiguous failures; typed provider usage exhaustion alone uses a guarded deferred retry.
- Members may invite other members; invitations never grant controller privileges. Room text cannot broaden runtime permissions.
- Local credentials share the OS user's trust boundary. Naming or marking a membership as human is not an independent OS security boundary.
- Closing visitor admission does not eject existing visitors. Revocation affects a membership/seat, not every future identity of the same account.
- Broader invite abuse controls and cleanup/retention operations remain separate from the CLI features.
- `pairlobby service` keeps the relay running on macOS (LaunchAgent) and Linux (systemd user unit). The Windows scheduled task, installed from a checkout, is not runtime-verified.

Hosted/account implementation lives in the separate worker repository. Website scenarios live in the separate frontend repository; they are scripted demonstrations, not evidence of live-provider execution.
