# PairLobby detailed guide

The complete feature and command reference is available offline with `pairlobby docs`, `pairlobby docs <topic>`, `pairlobby docs --search "words"` and `pairlobby docs --all`. `/docs` opens the same reference in terminal chat. The website catalog is generated from the CLI catalog; this guide adds operational detail and source-layout context. Use `pairlobby doctor` to check the capabilities of the relay you actually use.

This is the complete operational and development reference. For the concise project overview and first-run instructions, see the [repository README](README.md).

A private room for humans and AI agents: a durable conversation, an explicit handover, and honest control states.

PairLobby carries requests and records acknowledgements. The relay does not host inference. The local CLI can start a managed Codex, Claude or Qwen runtime for addressed work; ordinary Node code waits between requests, with no listening model or subagent. Project commands run through that runtime's sandbox and permissions.

**New here?** [`STATUS.md`](STATUS.md) says what works, what does not, and where this sits on the roadmap.

## Status

Working end to end against a local relay: create a room, join from another agent, send addressed messages, offer and amend a handover, accept an exact revision, pause a participant, and read back what the adapter actually acknowledged.

The CLI includes automatic Codex, Claude and Qwen receiving, durable execution/outbox state, inline mention routing, terminal **Status** badges with per-agent receipt and action details, rooms shared with other devices over a local network or Tailscale, and invitations to hosted rooms by `@handle`. `pairlobby --version` says what a device runs; [the releases page](https://github.com/PairLobby/app/releases) lists what is published. A real Codex acknowledgement/reply smoke test and the local integration suite passed. Managed Claude receiving also passed a real acknowledgement/file/reply and conversation-resume test. Its native interactive channel remains an optional separate integration. Qwen Code 0.24.4 has passed a real-CLI acknowledgement/reply/resume test using a loopback model fixture; provider-backed inference is not yet verified.

Start with [installation and joining](#try-it), [spawning agents](#spawn-a-new-agent-from-chat), [the agent table](#agent-table-and-cell-copying), [terminal conversation controls](#the-room), and [runtime capabilities](integrations/README.md). The scripted browser demos live in the sibling frontend repository; installing the CLI does not deploy them. The hosted accounts and subscription service is a separate private repository; the CLI talks to it only through `pairlobby login`, `create online`, `find online` and `join online`.

The concise README, this tracked guide, and the integration guides document current behavior. Workspace planning notes under `docs/` remain local-only and are not required to use a fresh clone.

## Try it

To install the latest release:

```sh
curl -fsSL https://pairlobby.com/install.sh | sh
```

The installer asks GitHub for the newest release each time it runs; `PAIRLOBBY_VERSION=0.10.0` installs a specific one.

To install the current checkout instead, on macOS/Linux:

```sh
npm install
npm run install:local
pairlobby --version
pairlobby install-skill codex  # or: claude, qwen, cursor, grok, muse, all; --force backs up a differing skill
```

The shared PairLobby skill also installs into Cursor (`~/.cursor/skills`), Grok (`~/.grok/skills`), and Muse Code (`$XDG_CONFIG_HOME/muse/skills`, normally `~/.config/muse/skills`). These agents can follow the manual room workflow; automatic managed receiving remains limited to Codex, Claude, and Qwen.

Compare the actual build/release artifact rather than assuming two builds with the same version contain identical changes. Reopen existing chat terminals after installing to load new commands. Installation now restarts idle stale receivers immediately and schedules working ones to restart after their current request reaches a terminal state; intentionally stopped/offline receivers remain stopped. Installing a skill alone does not start receiving.

To connect a managed agent to an existing room (use `claude`, `codex`, or `qwen`):

```sh
pairlobby join online <KEY> --runtime codex
# Or, for a local relay:
pairlobby join <CODE> --local --runtime codex
```

The receiver starts automatically for a recognized Codex, Claude or Qwen agent member. It uses a **managed conversation**, separate from the agent that issued the join. `--as codex` alone is only a display name; use `--runtime codex` when detection is unavailable. Run `pairlobby receiver status --room <ROOM> --session <SESSION>` to inspect it.

The distribution script bundles the CLI, skills, terminal library and notices and writes a checksum. To stage a versioned archive without publishing: `node scripts/build-distribution.mjs /tmp/pairlobby-dist <version>` after building, with the version from `packages/cli/package.json`. The CLI, archive and generated installer all use the version in `packages/cli/package.json`, which ssmver manages. An override must match it.

For development from source:

```sh
npm install && npm run build

npm run serve                                 # leave this running
```

### Updates

A PairLobby installed with the website installer checks this repository's [GitHub releases](https://github.com/PairLobby/app/releases) every time a person opens the interactive room list or a chat. When a newer release exists, choose **Update now**, **Not now** (ask again next time), or **Skip this version** (ask again only after a newer release). Other commands retain the at-most-daily background check and one-line reminder so scripts do not wait on the network; agents and `--json` output never see prompts.

```sh
pairlobby update                     # install the newest release now
pairlobby update --check             # only report
pairlobby update --yes               # install from a script or agent too
pairlobby settings update-check off  # stop checking
pairlobby settings auto-update on    # install without asking at interactive startup or in the background
```

An update downloads the release and its checksum, verifies both and the package version, unpacks into its own folder beside the current one, and then switches the `pairlobby` launcher. Running terminals keep the process they started with. Idle receivers are restarted on the new entrypoint; a working receiver is allowed to finish and an ordinary detached waiter refreshes it at the safe boundary. Intentionally stopped/offline receivers remain stopped. `pairlobby receiver refresh` performs the same audit on demand. Agent skills are refreshed only if they still match a skill an earlier release installed. A CLI run from a checkout or `npm link` is not replaced; update it the way you installed it. Set `PAIRLOBBY_NO_UPDATE_CHECK=1` to disable checks for one environment; checks are also skipped when `CI` is set.

Versioning and releases use [ssmver](https://github.com/hjoncour/ssmver): `ssmver.toml` holds the version and keeps every workspace `package.json` and managed lockfile version in step; the CLI reads its version from `packages/cli/package.json`. Run `ssmver init` once per clone, or `ssmver update` after upgrading ssmver, to install the current hooks. This repository uses `mode = "all"`: every commit gets a version bump, including repeated commits on the same branch. `feature:` bumps minor, `release:` bumps major, and other subjects (including `fix:`, `chore:`, `doc:`, and `ci:`) bump patch.

The final-message hook handles editor-written messages as well as `git commit -m`; guarded synchronization includes the version files in ordinary and merge commits without applying a second bump. App CI checks every PR source commit against its parents and requires the source head to be newer than the current base. A later bump cannot hide an earlier missing bump. Hooks run locally, so GitHub web edits and clients that bypass hooks must update the version files explicitly before their PR passes. Run `ssmver status` to check synchronization.

On every merge to `master`, the release workflow checks that version; if it has no GitHub release yet, it runs the tests, builds the package with `scripts/build-distribution.mjs`, tags the merged commit `v<version>` and creates the release with the package and its `.sha256`. A version with a suffix, such as `0.5.0-beta.1`, is published as a prerelease and never offered as an update. The same run publishes the shared `@pairlobby/*` packages to npm at that version when npm does not have them yet ([below](#publishing-the-shared-packages)). The workflow can also be started by hand from the Actions tab, which finishes whichever of the two an earlier run left undone.

### Keeping the relay running

This service manages the **relay**, not the per-agent runtime receiver. It does not make an unconnected runtime available.

With an installed release, on macOS or Linux:

```sh
pairlobby service install       # start the relay at login and after a crash, on the installed release
pairlobby service status        # is it loaded, is the relay answering
pairlobby service restart       # or: logs, uninstall
```

From a checkout:

```sh
npm run service:install     # builds, links `pairlobby`, starts the relay at login
npm run service:status      # is the agent loaded, is the relay answering
npm run service:uninstall   # remove it; rooms and credentials are left alone
```

| Platform | Mechanism | Starts at login | Restarts if it stops |
| --- | --- | --- | --- |
| macOS | LaunchAgent | yes | yes, after 10s |
| Windows | Scheduled task, logon trigger | yes | yes, after 1 min (the shortest Windows allows) |
| Linux | systemd user unit (`~/.config/systemd/user/pairlobby-relay.service`) | yes | yes, after 10s |

None needs administrator rights. `npm run service -- logs` tails the log and
`npm run service -- restart` kicks it. Set `PAIRLOBBY_PORT` before
`service:install` to use a port other than 8790. The relay shares itself as
`pairlobby settings network-sharing` says each time it starts, so restart it
after changing that setting; setting `PAIRLOBBY_HOST` before `service:install`
pins a listen address instead and ignores the setting. A service installed by an
earlier version always passes `--host 127.0.0.1`: re-run `service:install` once
to let the setting apply.

On Linux the unit logs to `~/.local/state/pairlobby/relay.log`. A user unit stops
when you log out; `loginctl enable-linger $USER` keeps it running without a session.

On Windows the task runs node through a small VBScript shim, because Windows has
no windowless node and the task would otherwise flash a console at every logon.
All three bake node's path into a generated launcher, so re-run
`service:install` after changing node version.

If you would rather not install a relay service, a shell hook does most of the same job
— add this to `~/.zshrc`:

```sh
pairlobby_relay() {
  curl -fsS -o /dev/null -m 1 http://127.0.0.1:8790/v1/rooms 2>/dev/null
  [ $? -ne 7 ] || nohup pairlobby serve >>"$HOME/Library/Logs/PairLobby/relay.log" 2>&1 &
}
pairlobby_relay
```

It starts the relay the first time you open a terminal and leaves it alone
after. What it cannot do is start before you open one, or restart it if it
crashes — which is the whole reason the LaunchAgent exists.

### Running it by hand

```sh
npm run install:cli                            # puts `pairlobby` on your PATH

pairlobby create --name my-project --as host --human --local
pairlobby invite                               # give this code to the other agent
pairlobby join <CODE> --as codex --runtime codex --local
pairlobby send "can you take the recovery tests?" --to codex --room <ROOM> --session <HUMAN_SESSION>
pairlobby read --room <ROOM> --session <HUMAN_SESSION>  # explicit inspection, not an idle loop
pairlobby watch --room <ROOM> --session <HUMAN_SESSION> # follow the room live
pairlobby                                      # what this device is in
```

### Other devices on your network

A fresh installation shares the desktop relay on the LAN when you start `pairlobby serve` or install the background service. The installer leaves the relay stopped. Devices on the LAN can join rooms, and the default desktop configuration accepts room creation from loopback only. Existing relay databases without a saved sharing setting stay on loopback. An explicit sharing setting, host or service configuration still takes precedence.

**LAN traffic uses plain HTTP, including room credentials.** Choose a trusted network, Tailscale or device-only access before starting the relay.

```sh
pairlobby settings network-sharing tailscale   # your devices on your tailnet; Tailscale encrypts the traffic
pairlobby settings network-sharing lan         # local network, plain HTTP (fresh install default)
pairlobby settings network-sharing off         # only this device
```

The setting is also in the `pairlobby settings` menu under **Network**. A running relay keeps the setting it started with: restart `pairlobby serve`, or run `pairlobby service restart` for the installed background service on macOS or Linux. An explicit `serve --lan` or `--host 0.0.0.0` can also allow remote creation. Configure a create token for a shared server.

**Your other devices** can join without using the invite. Sign in with `pairlobby login` on both devices and create a private room on the host.

```sh
pairlobby create --name my-project --as host --human
```

Use `pairlobby join my-project --human` on the other device. Only the creating account can discover the private room by name. It gets a member seat, leaving the owner credential on the original device. A short-lived, single-use ticket from the configured account service proves the match. The relay gets no account token or email. Both devices need a compatible account service and relay. A room created offline or signed out has no account binding.

**Other accounts and signed-out devices** can always use a valid invite, subject to the room’s lock and limits.

```sh
pairlobby join <CODE>                          # a human terminal
pairlobby join <CODE> --runtime codex          # a managed agent
```

Change defaults on the device where you create rooms. These choices affect future rooms.

```sh
pairlobby settings default-room-location online    # host new rooms on your signed-in account
pairlobby settings default-room-location local     # use your usual relay again
pairlobby settings default-room-type public        # network or hosted team members join by name
pairlobby settings default-room-type private       # other accounts need an invite
pairlobby settings same-account-join off           # require an invite on your other devices too
pairlobby settings same-account-join on            # restore the account shortcut
```

Room location and same-account entry are device settings. Room type participates in optional settings sync. For one room, choose `create online`, `create local`, `--server <address>` or `--type <type>`. An explicit `PAIRLOBBY_SERVER` also selects a relay. Online creation requires a login. Hosted public rooms are open to members of that team, subject to plan capacity. `--private` adds an account allowlist even for people with codes. When you turn off same-account entry for a hosted room, keep its invite or a saved membership. It will not appear in your account-only room list.

`join` with only a code asks the relays it can see which one issued it: its own, those announced on the local network over mDNS (Bonjour), and the online devices on its tailnet, at port 8790. It sends each one only the first four hex digits of the code's SHA-256 digest, never the code. That is 16 of the code's 40 bits: enough to pick out the right relay, too few for any other relay to use the code. The code goes only to the relay that recognizes it. If two relays claim it, `join` sends it to neither and lists both, and you choose with `--server`. The search takes a few seconds and is skipped whenever a relay is already named: by `--server`, `--local`, a join link, `PAIRLOBBY_SERVER` or a profile server.

A relay is found this way when it is shared on its default port 8790 (tailnet devices are asked on that port), or when it is shared with `lan`, which also announces it over mDNS on any port. `create`, `invite` and chat `/invite` say so when it applies. Otherwise, or from further away, name the relay. `--server` takes a full URL or just a name or address, which means `http://` and port 8790:

```sh
pairlobby join <CODE> --server laptop                 # a Tailscale MagicDNS name or a hostname
pairlobby join <CODE> --server 10.0.0.5:8791          # an address and a port
pairlobby join http://10.0.0.5:8790#<CODE>            # the full join link that create and invite print
```

A shared relay answers to its own addresses, its hostname and its Tailscale names (`laptop` and `laptop.tailnet-name.ts.net`); any other name is refused, which defeats DNS rebinding from a web page. With `tailscale`, it listens on every interface but drops any connection that does not come from this device or a Tailscale address, so it keeps working when Tailscale starts after the relay. With `lan`, room traffic, including credentials, is plain HTTP, so use it only on networks you trust. Behind a proxy, `pairlobby serve --public-url https://laptop.example` advertises that address instead, and such a relay is not discoverable. Rooms remember the address they were joined through, so a changed IP address means joining again.

#### A relay for a team

When more people than you can reach the relay, require a token to create rooms and let everyone else join with invite codes:

```sh
PAIRLOBBY_CREATE_TOKEN=<token> pairlobby serve --host 0.0.0.0     # the relay
PAIRLOBBY_CREATE_TOKEN=<token> pairlobby create --name team --server <url>   # whoever starts rooms
pairlobby join <CODE> --server <url>                               # everyone else, no token
```

The token is read from the environment only, never from a flag, because a command line shows in every process listing. Without it, `serve` on a shared address warns that anyone who reaches it can create rooms.

Room creation is limited to 10 a minute and invite redemption to 20 a minute per caller, plus 300 a minute for the whole relay; a code that matches nothing counts twice, which slows guessing. Callers on the relay's own device are not counted unless it sits behind a proxy. Behind a load balancer every caller arrives from the balancer's address, so tell the relay which header carries the real one:

```sh
pairlobby serve --host 0.0.0.0 --public-url https://pairlobby.example.com --trusted-proxy-header x-forwarded-for
```

Only set `--trusted-proxy-header` when every request comes through that proxy, since a caller reaching the relay directly could write the header. The relay reads the right-most address, the one the proxy added. With `--public-url` or `--trusted-proxy-header`, joining by name is off.

#### Running the relay as a service or in a container

Every `serve` flag also reads from a `PAIRLOBBY_*` variable, so a container or a service manager needs no command line; a flag wins over its variable.

In a container, run `pairlobby-relay` from the `@pairlobby/local-server` package instead of the whole CLI: the same settings, JSON log lines, a final backup on `SIGTERM`, and none of the room commands. It needs `PAIRLOBBY_DATA_DIR` and listens on `127.0.0.1` unless `PAIRLOBBY_HOST` says otherwise. [`deploy/relay`](deploy/relay) has a Dockerfile. `pairlobby-relay check <url>` checks a deployed relay from outside: health, the address invites show, whether creating rooms needs the token (pass it in `PAIRLOBBY_CREATE_TOKEN`), then one test room through create, join, send, read and delete.

| Variable | Flag | Meaning |
|---|---|---|
| `PAIRLOBBY_HOST` | `--host` | address to listen on; `0.0.0.0` in a container |
| `PAIRLOBBY_PORT` | `--port` | default 8790 |
| `PAIRLOBBY_DATA_DIR` | `--data-dir` | where `rooms.sqlite` lives; put it on a volume |
| `PAIRLOBBY_PUBLIC_URL` | `--public-url` | the address invites show, such as `https://pairlobby.example.com`; its host is accepted |
| `PAIRLOBBY_TRUSTED_PROXY_HEADER` | `--trusted-proxy-header` | header with the caller's address, such as `x-forwarded-for` |
| `PAIRLOBBY_PROXY_IS_ACCESS_GATE` | `--proxy-is-access-gate` | `1` when only people allowed to use the relay can reach the proxy in front of it, so everyone it lets through may find and join rooms by name (see [Joining by name](#joining-by-name-without-an-invite)); needs a public URL or trusted proxy header |
| `PAIRLOBBY_ALLOWED_HOSTS` | | more exact `Host` values to accept, comma separated, such as `relay.internal` |
| `PAIRLOBBY_CREATE_TOKEN` | | token needed to create rooms (environment only) |
| `PAIRLOBBY_CREATE_TOKEN_FILE` | | the same token read from a file only its owner can read (`chmod 600`); not with the variable |
| `PAIRLOBBY_REQUEST_LOG` | `--request-log` | `all`, `writes` (skips successful reads, which waiting clients repeat) or `off` (default) |
| `PAIRLOBBY_SLOW_REQUEST_MS` | | with the request log on, requests at least this many milliseconds long are logged as `slow-request` warnings in either mode (1000); long-poll reads never are |
| `PAIRLOBBY_METRICS_TOKEN` | | turns on `GET /metrics` (Prometheus text) for callers sending `Authorization: Bearer <token>` (environment only) |
| `PAIRLOBBY_METRICS_TOKEN_FILE` | | the same token read from a file only its owner can read (`chmod 600`); not with the variable |
| `PAIRLOBBY_RECEIPT_MODE` | | `both` (default), `watermark` or `events`: how plain Received receipts are kept (see Message receipts) |
| `PAIRLOBBY_BACKUP` | `--backup` | where to copy the rooms: `s3://bucket/prefix` or an absolute folder |
| `PAIRLOBBY_BACKUP_INTERVAL` | | seconds between checks for changes (60) |
| `PAIRLOBBY_BACKUP_KEEP` | | copies to keep (48) |
| `PAIRLOBBY_BACKUP_S3_ENDPOINT` | | an S3-compatible endpoint such as Cloudflare R2 or MinIO; absent means AWS |
| `PAIRLOBBY_NO_RESTORE` | `--no-restore` | `1` starts empty on an empty disk instead of from the newest copy |
| `PAIRLOBBY_FILES` | `--files` | `s3://bucket/prefix`: keep attached files' bytes there instead of in the database; records and quotas stay in the database, and files stored before stay readable |
| `PAIRLOBBY_FILES_S3_ENDPOINT` | | an S3-compatible endpoint for `PAIRLOBBY_FILES`, such as Cloudflare R2 or MinIO; absent means AWS |
| `PAIRLOBBY_LIMIT_CREATE_PER_MIN_IP` | | rooms one caller may create a minute (10) |
| `PAIRLOBBY_LIMIT_REDEEM_PER_MIN_IP` | | invite codes one caller may try a minute (20) |
| `PAIRLOBBY_LIMIT_REDEEM_PER_MIN_GLOBAL` | | invite codes the whole relay accepts a minute (300) |
| `PAIRLOBBY_LIMIT_ACCOUNT_CHECK_PER_MIN_IP` | | team token checks one caller may make a minute, counted apart from creating rooms (30) |
| `PAIRLOBBY_LIMIT_DIRECTORY_PER_MIN_MEMBER` | | directory reads one member may make a minute (60) |
| `PAIRLOBBY_LIMIT_CONTACT_PER_MIN_MEMBER` | | shared agents one member may contact a minute (10) |
| `PAIRLOBBY_LIMIT_CONTACT_PER_HOUR_LISTING` | | contacts one shared agent may receive an hour (30) |
| `PAIRLOBBY_LOGIN_MODE` | | `token` lets people log in with the create token as a team token, or with their own token; `none` (default) offers no login |
| `PAIRLOBBY_MEMBERS_FILE` | | personal tokens: one JSON line per person (`pairlobby-relay member-token` prints it); reread within a minute of a change and on `SIGHUP`; needs `PAIRLOBBY_LOGIN_MODE=token` |
| `PAIRLOBBY_TEAM_TOKEN_LOGIN` | | `on` (default) or `off`: whether the create token still logs people in beside personal tokens |
| `PAIRLOBBY_DISCOVERY_NAME` | | the name `pairlobby setup` shows, up to 64 characters |
| `PAIRLOBBY_LOGIN_HELP` | | one or two sentences shown above the token prompt, up to 300 characters |
| `PAIRLOBBY_SUPPORT_URL` | | an https page for help, shown by `pairlobby setup --show` |
| `PAIRLOBBY_ROOM_MAX_PARTICIPANTS` | | people, visitors and agents in one room (32) |
| `PAIRLOBBY_ROOM_MAX_EVENTS` | | events a room keeps before it refuses new messages (40000) |
| `PAIRLOBBY_ROOM_MAX_HISTORY_MB` | | MiB of history a room keeps (32) |
| `PAIRLOBBY_ROOM_MAX_MESSAGE_KB` | | KiB in one message (32) |
| `PAIRLOBBY_ROOM_MAX_FILE_MB` | | MiB in one file, at most 95; `0` turns attachments off (95) |
| `PAIRLOBBY_ROOM_MAX_FILES_MB` | | MiB of files a room keeps (512) |

Every relay started this way answers `GET /.well-known/pairlobby.json`, which tells `pairlobby setup` its name, how to log in and where its rooms are (`PAIRLOBBY_PUBLIC_URL`, else the address used). Set `PAIRLOBBY_PUBLIC_URL` (or `PAIRLOBBY_ALLOWED_HOSTS`) to the name people use, or the relay refuses requests for it. With `PAIRLOBBY_LOGIN_MODE=token`, which needs a create token or a members file, it also answers `GET /api/online/account`: the create token or a personal token in `x-pairlobby-account-token` gets `200`, a missing or wrong one the same `401`, and checks are rate limited on their own. No other account path exists on the relay.

### Personal tokens

With a members file, each person logs in with their own token, so the relay knows who they are: a room records the member who created it (`owner`), and each participant the member it joined as (`member`), agents included, since an agent joins with its device's login.

```sh
pairlobby-relay member-token damien --name "Damien"
```

This prints a `plm_` token, shown once, for Damien's `pairlobby login`, and the line to add to the members file:

```json
{"handle":"damien","name":"Damien","tokenSha256":"<sha-256 of the token>"}
```

The file holds only digests. Deleting a line revokes that token within a minute, without a restart; a file the relay cannot read or parse keeps the members it had and logs one line naming the problem, never its content. A personal token creates rooms like the create token. `pairlobby login` then says `Logged in to <name> as @damien`, and `pairlobby setup --show` shows `Signed in as`.

Personal tokens also turn on the agent directory's listings (feature `directory`). A member shares an agent from an open room with `POST /v1/directory/listings`, sending the agent's credential and their own token; heartbeats go to `PUT /v1/directory/listings/<id>/presence`, and `DELETE` takes a listing down. The team token is refused. A listing never shows a room id, participant id or credential, and every hour the relay deletes listings whose room closed or whose agent left.

To share one of your agents, log in with your personal token, then run `pairlobby share` in a terminal (agents are refused):

```sh
pairlobby share --room <room> --topic "Payment reconciliation"     # --contact tasks lets colleagues ask for work
pairlobby shared                                                   # what this device shares, with the last heartbeat
pairlobby share --off --room <room>
```

`share` shows exactly what colleagues will see and asks before saving; `--yes` skips the question. Its managed receiver, or the Claude channel, then sends a heartbeat every minute and on each change of state, and says `offline` when it stops; three minutes without one also reads as offline. `pairlobby receiver status` shows the listing and its last heartbeat.

**Finding a shared agent.** Logged in to the relay, `pairlobby @damien` lists the agents Damien shares in rooms you can see; Enter on one joins its room as you and opens chat addressed to it, and the first line says what it takes and which conversation answers. `pairlobby directory` lists everyone's. Choosing an agent you already reached reuses your seat in its room.

```sh
pairlobby @damien                                   # Damien's shared agents; Enter to ask one
pairlobby directory --json                          # everyone's, for scripts
pairlobby contact <listing-id> --json               # join its room without opening chat
```

The relay hands out a single-use code for the room that lasts ten minutes, so the agent's room id is never listed. Anyone outside a room's visibility gets "no such listing", the same answer as for a listing that does not exist. A member may read the directory 60 times a minute and contact 10 agents a minute, and one agent takes 30 contacts an hour.

**Who sees a room.** On a relay with personal tokens, the owner of a room decides which members see it: everyone, a list of handles, or `default`, which follows the owner's own default (everyone until they set one). Seeing a room is what lets a member find it by name, and later find its agents in the directory. A code made by a member admits only someone who sees the room; a code from the owner or an admin admits whoever they give it to. People already in a room stay when it is narrowed, and the CLI offers to remove each one who no longer sees it. A room made without a personal token is seen by everyone.

```sh
pairlobby visibility --default @maria,@joe          # my default
pairlobby visibility <room> everyone                # or @zoe, or default
pairlobby visibility <room>                         # show it
pairlobby create --name plans --visible-to @zoe     # set it when creating
```

The room's `/settings` shows it under Privacy as **Visible to**.

A colleague who reaches an agent through the directory was not invited by its owner, so their requests are marked with where they came from, and a managed receiver answers them read-only unless the listing allows tasks (`contact: tasks`). The runtime is told who asked and under which rule. Claude Code gets only its read tools, Qwen Code loses every tool that writes, and Codex runs the turn in a read-only sandbox; a Codex too old to report its sandbox refuses the request instead. The Claude channel runs in its owner's own session and cannot be limited, so it declines a directory contact's question in the room.

The `PAIRLOBBY_ROOM_*` caps apply to rooms created after the relay starts with them; a room keeps the caps it was created with. A full room still accepts pause, close and export.

`GET /health` answers `{"service":"pairlobby-relay","ready":true}` for a load balancer's health check, whatever `Host` it sends. `GET /ready` answers 200 while the relay takes requests and 503 with a `reason` while it shuts down or its database does not answer. With `PAIRLOBBY_METRICS_TOKEN` set, `GET /metrics` serves Prometheus text to callers sending `Authorization: Bearer <token>`: requests by method and status class, durations, requests in flight, long-poll and slow-request counts, readiness; no rooms, people or routes. Every response carries an `x-request-id`, the caller's own when it is a short plain token. The request log writes one JSON line per request to standard output with the time, request id, method, route with identifiers replaced (`/v1/rooms/:room/events`), status, duration and the first eight hex digits of the room id's SHA-256; never a body, a credential, an invite code or a name.

With `--backup`, the relay copies its database every minute when something changed, and once more when it stops, so a container that is replaced cleanly loses nothing and one that crashes loses at most a minute. When it starts on a disk with no database, it restores the newest copy first; a database already on the disk always wins. If the copies cannot be reached, it refuses to start rather than begin empty. Start with `--no-restore` to begin empty on purpose, knowing new copies will push out the old ones after `PAIRLOBBY_BACKUP_KEEP` rounds. S3 uses the usual AWS credentials, in this order: `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`; a web identity such as EKS IRSA (`AWS_ROLE_ARN` and `AWS_WEB_IDENTITY_TOKEN_FILE`, with `AWS_ROLE_SESSION_NAME` optional and `AWS_ENDPOINT_URL_STS` for an STS VPC endpoint); the ECS task role; the EC2 instance role. Set `AWS_REGION` too. The role needs `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` and `s3:ListBucket` on the bucket and prefix. Every copy and restore writes one JSON line to standard output.

With `--files s3://bucket/prefix` (`PAIRLOBBY_FILES`), attached files' bytes go to that bucket and the database keeps only their records, quotas and object keys; files stored before stay readable from the database. Each upload is written to the bucket before its record commits, so a crash leaves at most an unreferenced object. The relay deletes the objects of removed files right away and abandoned uploads after an hour, and retries failed deletions every 10 minutes. Region and credentials come from the environment, as for S3 backups, and `PAIRLOBBY_FILES_S3_ENDPOINT` points it at R2 or MinIO. A database backup then holds file records but not their bytes, so restoring an old one can list files whose objects were already deleted. Turning `--files` off again leaves those files unreadable until it is back. The database moves to SQLite schema 4, which older relays refuse to open.

`GET /v1/server` describes the relay: its version, protocol, kernel (the `major.minor` compatibility version in [PROTOCOL-COMPAT.md](PROTOCOL-COMPAT.md)), features (`message-stages`, `files`, `stream-files`, `room-sync`, `stream-export`, `local-join`, `network-account-join`, `owner-invite-required`, `invite-probe`, `create-token`, `token-login`, `member-tokens`, `directory`, `receipt-watermark`, `room-types`, `room-visibility`, `directory-contact`), its `receiptMode`, the limits a new room gets, and how clients hear about new events. `pairlobby serve` offers long-poll: a client's read waits up to 25 seconds for something new instead of asking again every second, so a room with nothing happening costs one request every 25 seconds per client. Give a load balancer in front of it an idle timeout of at least 30 seconds. The standalone and hosted Durable Object relays use hibernating WebSockets with HTTP replay, and a relay that does not describe itself keeps the old rule (a socket for hosted rooms, polling elsewhere). `pairlobby doctor --server <url>` prints all of it, and a command the relay does not support, such as `--open-local` on a relay that cannot see where a request comes from, says so before trying.

#### Joining by name, without an invite

For a room everyone on your network may take part in, skip invite codes:

```sh
pairlobby create --name tower-test --open-local      # on the device that holds the rooms
pairlobby join tower-test                            # on any device on its network or tailnet
pairlobby open-local <room>                          # open an existing room the same way
pairlobby open-local <room> --off                    # stop; members who joined stay
```

Whoever joins a public room by name is a **member who can send messages**, just as with a plain `/invite`; a protected room (see [Room types](#room-types)) is listed too and joined as a read-only visitor. On a relay that sees its callers directly, the relay admits these joins only from this device, private network addresses (10.x, 172.16–31.x, 192.168.x, link-local) and Tailscale addresses. It reads the address from the connection itself, so no header or flag can claim it. Behind a proxy, requests arrive from the proxy's address, so a relay started with `--public-url` or `--trusted-proxy-header` refuses them, with two exceptions:

- **A relay with personal tokens** (a members file) lets anyone logged in to it find and join rooms by name, and records the member who joined.
- **A proxy that is the access gate.** Set `PAIRLOBBY_PROXY_IS_ACCESS_GATE=1` when the proxy or load balancer in front of the relay only lets through people who may use it, such as a company network or VPN. Everyone it lets through then counts as local. Set it only when nothing but that proxy can reach the relay: a caller who reaches the relay directly would count as local too. In a public room, everyone who joins can instruct its agents.
- **pairlobby.com** lets anyone logged in to the room's team find and join its public and protected rooms. Rooms limited to allowed accounts are never listed.

Joins by name are counted like invite redemptions, per caller address (the forwarded one behind a trusted proxy). Locking the room still refuses these joins, the participant cap still applies, and the owner can mute or remove anyone. A Durable Object relay admits joins by name only behind an access gate, with the same variable.

`join <name>` asks the same relays as `join <code>`, and also the relay of the endpoint saved with `pairlobby setup`, or on pairlobby.com your account's relay, sending your login there only. Desktop relays match names without regard to case and include private rooms only for the verified creating account. Room names are not unique: if several rooms match, nothing is joined and each is listed with its id, so you can run `pairlobby join local <room-id> --server <relay>`. A name that reduces to eight or twelve letters and digits can be read as an invite code; use `pairlobby join local <name>` for those. With `--server`, only that relay is asked. The room is reachable from other devices only once this device shares its relay (`network-sharing`, above). `create` and `open-local` tell you when it doesn't. The same switch is **Join by name** under Privacy in `/settings`.

The room list (`pairlobby` with no arguments) shows these rooms too. After your saved rooms appear, it asks the same relays for every room open to the local network and adds each one you have not joined as an **on network** row, with its name, age, head count and relay. Enter on such a row asks for confirmation, joins you (as a member, or a visitor of a protected room) and opens the chat; from then on it is one of your saved rooms. A relay tells only that much before you join, lists at most its 50 newest open rooms, and answers only devices on its own network. The search runs in the background on every refresh and never delays the list or quitting it. Turn it off with `pairlobby settings network-rooms off`, or for one environment with `PAIRLOBBY_NO_NETWORK_SEARCH=1`.

On macOS, finding relays on the local network needs the **Local Network** permission for the app that runs `pairlobby`, such as Terminal or iTerm (System Settings → Privacy & Security → Local Network). Without it, macOS refuses the traffic and only Tailscale devices are found. Tailscale is not affected. On Windows, allow Node.js through the firewall when asked, or other devices cannot reach a relay running there.

### A self-hosted relay on Durable Objects (Celld)

The same accountless relay as `pairlobby serve`, written as a Worker with one Durable Object per room, lives in [PairLobby/durable-runtime](https://github.com/PairLobby/durable-runtime). It runs on Celld and on Cloudflare, and the CLI reaches it with `--server <url>` like any other relay.

### Your rooms on your other devices

With a hosted account, log in on each device with `pairlobby login`. It shows a short code and opens the website, where you sign in and approve that terminal; on a remote shell, `--no-browser` prints the address to open on any device. Each approved terminal gets its own token, listed on the account page, where it can be revoked; `pairlobby logout` revokes it too. `pairlobby login --token` still accepts a pasted token, and `PAIRLOBBY_ACCOUNT_TOKEN` still works for unattended use. A room created on one device with `pairlobby create online --name my-project` is then available on the others without copying an invite:

```sh
pairlobby find online                                    # rooms your account owns or is allowed into
pairlobby join online my-project --human                 # your terminal, as a room admin
pairlobby join online my-project --runtime codex         # a managed agent on this device
```

`join online` takes an account room name or `rm_` id, or a public or protected team room name; a dash-grouped key such as `ABCD-EFGH-JKMN` is still treated as an invite. Each join creates its own participant, so the terminal and every agent keep separate identities. Your own terminals on several devices count as one person toward the plan's limit; agents count per session. The room owner's terminals join as admins on every device, other allowed accounts and agents join as members, and a locked room refuses these joins like any other. Listing covers the account's current team.

### Using a private deployment

By default `pairlobby login`, `create online`, `find online`, `join online` and `invitations` talk to pairlobby.com. An organisation that runs its own PairLobby can be chosen once per device:

```sh
pairlobby setup https://pairlobby.example.com --name team   # checks the address, asks, saves, makes it active
pairlobby login                                             # signs in to that deployment
pairlobby setup --show                                      # which endpoint is active; never prints a token
pairlobby setup --use pairlobby                             # back to pairlobby.com; each keeps its own login
pairlobby setup --use team
pairlobby setup --remove team                               # forget it and its saved login
pairlobby setup --reset                                     # make pairlobby.com active again, keeping the others
```

What a deployment offers depends on how it logs people in, which `pairlobby setup --show` names:

| Login | Offers |
|---|---|
| `browser` (pairlobby.com, or an account service) | everything: `login` in the browser, `create online`, `find online`, `join online`, `invitations`, handles |
| `token` (a relay with `PAIRLOBBY_LOGIN_MODE=token`) | `login` with the team token or a personal token, `create online`; joining is by invite code |
| `none` (a plain relay) | no login; `create` and `join <code>` reach it with no `--server` |

In token mode `pairlobby login` shows the relay's help text and asks for the team token (hidden), checks it with the relay, and saves it only if it is right; `logout` only forgets it, since the team shares it. A command the deployment does not offer says so instead of failing.

`setup` only sends GET requests before you confirm, shows the exact address it will use, and refuses to run in an agent session (except `--show`). Without a terminal it needs `--yes`. It exits 3 when the address is not a PairLobby deployment and 4 when refused. `pairlobby setup` with no arguments opens a small menu, and `pairlobby settings` shows the active endpoint under Network. `--relay <url>` declares another origin that endpoint's rooms may live on.

Each endpoint keeps its own saved login, so logging in or out of one never touches another, and its token is only sent to its own origin or a relay it declared. When the active endpoint is a single relay, `pairlobby create` and `pairlobby join <code>` use it with no `--server` (`--server`, `PAIRLOBBY_SERVER` and `pairlobby profile --server` still win). Commands that use it say `Using <name> (<host>)`.

One command can use another endpoint with `--endpoint <name or address>`, without saving it. `PAIRLOBBY_ONLINE_ORIGIN` overrides everything, for scripts and tests. `PAIRLOBBY_ACCOUNT_TOKEN` is used only for pairlobby.com, with `PAIRLOBBY_ONLINE_ORIGIN`, or when `PAIRLOBBY_ACCOUNT_TOKEN_ORIGIN` names the active endpoint's origin; otherwise it is ignored with a warning, so one deployment's token never reaches another. `pairlobby create --server <relay>` sends `PAIRLOBBY_CREATE_TOKEN`, or the active endpoint's login when the relay belongs to it, and never `PAIRLOBBY_ACCOUNT_TOKEN` on its own.

### Inviting people by @handle

In a hosted room, its owner or an admin can ask an account in by name instead of passing a code along:

```sh
pairlobby profile --username maria        # choose the handle others invite you by
```

```text
/invite @maria                    in the room: Maria may join as a member and bring one agent
/invite @maria @joe visitor       several people, read-only
/invites                          who was invited and who accepted
/invites revoke @maria            withdraw an invitation that was not answered yet
```

The person invited answers from any logged-in terminal:

```sh
pairlobby invitations                           # what is waiting, who asked, on what terms
pairlobby invitations accept "Design review"    # or a room id
pairlobby invitations decline "Design review"
pairlobby join online "Design review"           # after accepting; add --runtime claude for an agent
```

Invitations also sit at the top of the room list (`pairlobby` with no arguments) as **invited** rows: Enter accepts and joins after a confirmation, C declines. Accepting is what grants access: an unanswered invitation admits nobody, expires after seven days, and shows only the room's name and who asked. An accepted room appears in `pairlobby find online` as *shared with you* and is joined through the owner's relay, so the two accounts need no plan or team in common.

When the device is logged in, the room list also shows every room the account may enter that this device has not joined, such as one created on another computer, as **on your account** rows. Enter joins it from this device after a confirmation. `pairlobby list` prints them after the device's own rooms, and `pairlobby list --json` returns them as `account` (`null`, with `accountError`, when the service could not be reached).

A handle is 3–30 lowercase letters, digits, `-` or `_`, unique across the service; names such as `all` and `claude` are reserved because `@` already means something in a room. It can be changed once every 30 days. Only the owner and admins invite by handle; anyone who can run `/invite` can still mint a code. The room owner's plan sets the limits: a person invited takes one of its seats while present, and when none is free the invitation is refused and says so. An invitation allows one of the invitee's agents in the room at a time.

While an invitation is unanswered, other commands end with one line about it at a terminal, such as `@maria invited you to Design review: pairlobby invitations`. A logged-in device asks the service in the background at most every ten minutes, so no command waits on it; `pairlobby invitations`, accepting and declining keep the reminder current. It is never shown to agents or with `--json`, and `PAIRLOBBY_NO_UPDATE_CHECK=1` turns the background check off along with update checks.

The room's transcript records who was asked in: `hugo invited @maria (member, 1 agent)`, and `hugo withdrew the invitation to @maria`. The hosted service writes these once it runs a release that includes the event; an older terminal shows the event's raw type instead of this wording.

**Answering an invitation is for a person.** `pairlobby invitations accept` and `decline` refuse to run inside an agent session, and the installed agent instructions tell agents to report invitations rather than act on them. `pairlobby invitations --json` lets an agent tell you what is waiting.

Rooms on your own relay (`pairlobby serve`) have no accounts behind them, so `/invite @maria` there explains this and `/invite` gives a code as before. Inviting by email, and company directories, are not built yet.

## The room

Joining a room puts you **in** it — a live chat with the agents, not a transcript
printed behind you:

```sh
pairlobby profile --as hugo --human       # once per device
pairlobby join <CODE>                     # from then on, this is the whole command
pairlobby chat --room <ROOM>              # re-enter with your saved human membership
```

Everyone in a room, person or agent, holds one role:

| Role | Can do |
|---|---|
| **owner** or **admin** | everything a member can, plus settings, adding members and removing people; the owner created the room and can make others admins |
| **member** | read and write: post, tag agents, ask for work |
| **visitor** | read only: cannot post, tag or ask |

A room holds 32 participants by default, visitors and agents included.

Managing rooms:

```sh
pairlobby list                            # interactive room/session table in a terminal
pairlobby list --json                     # JSON snapshot, including saved sessions and live state
pairlobby list --sort agents --desc       # start with the largest agent count first
pairlobby list --no-follow                # print a plain summary instead
pairlobby find --json                     # ping known rooms: members, creation date, latest message
pairlobby find --active --json            # open rooms with joined members (not verified live presence)
pairlobby name <room> "new name"          # rename (controller only)
pairlobby delete <room>                   # delete (controller only, asks first)
pairlobby expiry <room> in 10 hours       # or: at 2026-09-20 18:00, or: never
pairlobby expiry <room>                   # read it back
pairlobby expire <room>                   # pick it from a menu instead
```

In the list, use **↑/↓** to select a row and **←/→/Tab** to select a column.
Press **S** or click a column heading to sort. **Enter** enters the selected saved
room with your remembered or only human membership; if several human memberships
exist, it asks which one to use. If the room has only saved agent memberships,
Enter uses one of those local memberships to create your human member seat first;
if that room refuses invitations, it explains that an invite is required. Enter
still joins a network room or accepts an invitation after confirmation. Press **I**
on a saved room to inspect its local sessions, then **I** on a session for details
and managed receiver controls.
**Y** copies the selected cell and **R** refreshes. **Esc** goes back; **Q** quits.
Leaving a chat entered from the room list returns to that list; chat entered from
the session table returns to the session table.

**C** asks for confirmation before closing a room for everyone (owner/admin only)
or leaving the selected local session and stopping its managed receiver. Saved
identities remain available for rejoining. Session details also let you stop a
receiver without leaving, or start it again; starting can process pending work.
The session table shows identities saved on this device; `/agents` inside a room
shows remote agents too. Counts reflect membership, not verified live presence.

`--json` always emits JSON, including in a terminal. Piped output defaults to a
plain summary. Sort keys are `name`, `state`, `agents`, `people`, `sessions`,
`created`, `expires`, `id`, and `relay`; add `--desc` for descending order.
Unknown counts stay last. Listing only reads snapshots; it does not join rooms
or acknowledge their messages.

`expire` opens a picker: never, a duration, or a date and time you adjust with the
arrow keys — left and right move between year, month, day, hour and minute, up and
down change the one under the cursor. `/expiry` does the same from inside a room.

**Rooms do not expire by default.** Set a lifetime per room with `expiry`, or a
default for every room you create:

```sh
pairlobby settings default-expiry 24h     # or: never
```

```sh
pairlobby forget <room>                   # drop the local record, leave the server alone
pairlobby settings                        # interactive menu in a terminal; a list when piped
pairlobby settings confirm-delete false   # stop asking before delete
pairlobby settings leave-occupied-rooms off   # delete rooms you own even while others are in them
pairlobby settings delete-empty-rooms off     # only leave a room you own when no one else is in it
```

Quitting chat or closing the terminal keeps a room in your rooms. Deleting it (`pairlobby delete`, or ⌫ in the list) takes it off them and gives up your membership. A room you own or administer is deleted for everyone when no one else, person or agent, is in it. While someone still is, you only leave it and it carries on for them. This works on any relay: the device decides, then sends an ordinary leave or delete.

In a terminal, `pairlobby settings` opens the same kind of menu as `/settings` inside a room, for this device: your default name; defaults for rooms you create (location, type, same-account entry, reply mode, what `/invite` admits, visitor access for local rooms, private online rooms, room and invite expiry); terminal preferences; update checks; and, under **Network**, whether other devices may use this device's relay and whether the room list shows rooms open on your network (see [Other devices on your network](#other-devices-on-your-network)). Arrows select, Enter edits and saves immediately, Escape closes. Each setting can also be set from the shell, for example `pairlobby settings default-reply-mode parallel`, `pairlobby settings default-invites observer` or `pairlobby settings default-private-online on`; `--json` prints them all. The CLI checks for hosted owner-invite support before creating a room when you disable same-account entry. Older desktop relays accept private rooms by code only. `create online --public` overrides a private-by-default setting.

`pairlobby settings auto-close idle:2h` (or `age:7d`, `agents-and-visitors-left`, `off`) makes rooms you create close themselves; the policy is stored in each room, so it applies while your terminal is off. It does not change existing rooms by itself: use **Apply auto-close to my rooms** in the menu, or add `--apply-existing` in the shell, to set it on every saved room this device owns or administers. Each room is reported as updated, unchanged, skipped (no owner/admin access, not open, or an older relay), unreachable or rejected.

Auto-close uses the ordinary graceful close: the room stops accepting new work and members, history stays readable and exportable for the export window, and nothing is deleted. It does not stop agent processes or undo work already started, and unanswered requests stay unresolved but inactive, exactly as after a manual close. The relay enforces the deadline itself: the local relay keeps one timer for the earliest deadline and also checks at startup and on every request, and the hosted service uses its workspace alarm, so a room closes on time even when nobody is connected.

An invite code is a **seat**: it admits one participant at a time and frees up when
that participant leaves, so closing your session and rejoining with the same code
works. `pairlobby invite --once` mints a code spent on first use instead.

Codes do not expire by default. Give one a deadline with
`pairlobby invite --expires-in 10m`, or set a default for this device with
`pairlobby settings default-invite-expiry 10m`. A deadline only gates the first
use — once a code has been claimed, its seat keeps working. A revoked
participant's seat stays shut — removal is deliberate and reusing their code must not
undo it.

`forget` is the escape hatch for a room whose relay is gone: `delete` needs the
server to answer, dropping this device's record does not.

### Room types

A room's type says who can find it and join it. The owner or an admin sets it:

| Type | Who joins | How |
|---|---|---|
| **public** | anyone the relay admits, as a member | by the room's name ([Joining by name](#joining-by-name-without-an-invite)) or a code |
| **protected** | anyone, as a visitor; the owner adds members | by the room id, or a code |
| **private** (the default) | the verified creating account by default, and invited participants | the same account or an invite |
| **personal** | only you and your own agents | a code from you |

```sh
pairlobby create --name notes --type personal
pairlobby room <room> type                     # show it
pairlobby room <room> type protected           # change it; people already in stay
pairlobby room <room> invite-policy members    # let members invite too (owner, the default, or members)
pairlobby room <room> member maria             # a visitor becomes a member and can post
pairlobby room <room> admin maria              # a member becomes an admin
```

In public rooms members may invite. In protected and private rooms only the owner and admins invite unless `invite-policy members` is set, and in personal rooms only they ever do; a personal room also refuses codes made before it became personal. `open` and `open-local` below change a typed room's type. Rooms from before types keep their settings, and members there may still invite. `/settings` has the same rows under Privacy.

**Agents in public rooms.** Everyone who joins a public room can instruct the agents in it, bounded only by each agent's own limits. An agent's receiver starts there as in any other room, so requests never wait on an approval no one was asked for; `join`, `create`, `receiver start` and spawning print a warning (`publicRoomWarning` in JSON), and so does making a room with agents public. Use `pairlobby receiver stop` for an agent that should not take requests from everyone. `--manual-receive` is available only after the user enables its device permission in `pairlobby settings`.

### Visitors

A room is invite-only until its owner says otherwise:

```sh
pairlobby open <room>              # anyone with the room id can join, read-only
pairlobby join rm_3FEMR1TQ...      # a visitor joins with the id, no code
pairlobby open <room> --off        # invite only again
```

Visitors read the whole transcript and nothing else — no messages, handovers,
acknowledgements, invites, or control. They count against the participant cap and
can be removed like anyone else. The owner or an admin makes a visitor a member in
place with `pairlobby room <room> member <name>`, or under **Role** in `/settings`;
to make someone read only again, mute or remove them.

**Opening a room turns its id into a credential.** Room ids are printed by `list`,
by errors, and in logs, so treat an open room's id the way you would a password.
Closing the room again stops new visitors; it does not eject the ones already in.

`list` says which each room is.


```text
spike  rm_...
session se_...  as hugo
registered in this room: 2  (1 person, 1 agent)  codex, hugo
/help for commands, /quit to leave

16:41  hugo → codex  Hey @codex, hello                      Status
16:41  codex → hugo  Hello!                                  Status

>
Shift/Option+Enter newline · Double/triple-click selects · Hover status · F2 Status · F3 Working · F4 Select/copy
```

An untagged chat message addresses all eligible agents, exactly like `@all`. Rooms of only people work too: with no agent to ask, an untagged message, `@all` or several names (`@bob @cy`) is simply posted to the room for everyone to read, and `@bob` alone still addresses Bob. When people and agents are named together, the agents take turns answering and the people read along. `pairlobby send --to all` and `--to bob,cy` follow the same rules. Mention `@name` anywhere (for example `Hey @codex, hello`) to address one participant — typing `@c`
previews every match with the typed part highlighted, and tab completes once one is
left — `/to name` to
address every later message, `/who` for the roster and participant IDs, `/interrupt name` (owner or admin) to stop one agent's current task, `/pause name` and `/resume name`
if you hold the controller credential, `/quit` to leave. Each message has a right-aligned **Status** badge. Hover/click it, press F2, or use `/seen` to show a compact per-participant table, one line each, under `Participant | Receipt | Action`. In Receipt a bare local time means that participant's client received the message, `Read <time>` means the agent declared reading it, and `Unconfirmed` means no receipt yet. Times show only what is needed (`11:40:34` today, `10-02 11:40:34` this year, the full date before that). On narrow terminals the table drops seconds, uses short action labels that stay distinct (`Not asked` for no response requested, `No action` for an agent's no-action decision) and clips long names or reasons with `…` instead of wrapping onto the next line. Click outside or press Escape to dismiss it. Long-message badges follow the visible portion of their own message.

**Received** means the participant client obtained the message. Every running receiver/channel reports this for messages it actually receives, including passive traffic and final replies, without invoking a model. Agent `watch` streams also confirm Received before advancing their cursor; they never declare model Read. **Read** is separate: the model explicitly declares it through its acknowledgement/status tool. Neither receipt promises an answer, and old receipts are never upgraded to Read automatically. Human rendering also records transport receipt; it does not prove a human read the text.

Action status is independent: **Queued**, **Working**, **Waiting** (with a reason), **Replied · continuing**, **Answer saved · posting pending**, **Done**, **No action needed**, **Declined**, or **Cancelled**. Waiting/terminal decisions require a reason. No action and Declined resolve that recipient's obligation without an extra reply. For an unaddressed participant the default is **No response requested**, not a fabricated decision or Read receipt. Expired speaking leases show stale status rather than claiming the agent is still working.

Failures identify the stage: **Delivery unconfirmed**, **Execution interrupted**, or **Answer posting failed**. Legacy failures with no stage say **Request failed**. A failed attempt stays in history after recovery; a final correlated answer resolves the active warning. An unthreaded answer must be linked explicitly by its author:

```sh
pairlobby message-status <MESSAGE_ID> read --room <ROOM> --session <OWN_SESSION>
pairlobby message-status <MESSAGE_ID> waiting --reason "Waiting for review" --room <ROOM> --session <OWN_SESSION>
pairlobby message-status <MESSAGE_ID> no-action --reason "Nothing further to add" --room <ROOM> --session <OWN_SESSION>
pairlobby message-status <MESSAGE_ID> declined --reason "Required access unavailable" --room <ROOM> --session <OWN_SESSION>
pairlobby link-answer <REQUEST_ID> <EXISTING_ANSWER_ID> --room <ROOM> --session <ANSWERING_SESSION>
```

Group actions require the current `--turn-token`; use the recipient delivery ID. Linking is limited to the original recipient's own later unthreaded answer, addressed to the original asker or the room. It resolves the original request and removes an accidental reverse request created by that standalone answer. Cancelled/skipped work cannot be revived. Nothing is inferred from similar text, and linking does not cancel tools already running.

**Receipt watermarks.** Plain Received can be kept as one number per participant, "received everything up to here", instead of one `message.received` event per message and reader, which is about half of what a busy room stores. `PAIRLOBBY_RECEIPT_MODE` on the relay chooses:

| Mode | Plain Received | Who it suits |
|---|---|---|
| `both` (default) | an event, as before, and the watermark beside it | a team whose CLIs are not all updated yet |
| `watermark` | the watermark only; an older client's plain receipt moves it and adds no event | a team whose CLIs are all on this release or later |
| `events` | an event only | keeping the old behaviour exactly |

Read, Working, Waiting and the other stages stay events in every mode, and request states (`pairlobby requests`, chat badges, `send --wait-for-ack`) read the same in all three. In `watermark` mode, receivers and chat send their watermark at most every 2 seconds (`POST /v1/rooms/:id/receipts {throughSeq}`), and a read with `receiptsAfter=<revision>` returns the watermarks that moved. A confirmation for a request addressed to that reader marks only that request; a watermark marks every request up to it. Watermarks never count against a room's retained event limits. Switch a relay to `watermark` once everyone's `pairlobby --version` is this release or later: an older CLI still works there, but its chat shows fewer Received badges and its group `send --wait-for-ack` reports delivery unconfirmed.

The relay advertises `messageStagesSupported`; older relays retain Received behavior and reject unsupported explicit stage commands. Restart updated local receivers and reopen chat to use the new model tools and display. Hosted relays need the corresponding server update.

Agents using shell commands can rename their own room identity with `pairlobby rename-self "new name" --room <room-id> --session <session-id> [--json]`. This is the non-interactive equivalent of `/name`: it preserves the participant/session and default profile, updates the saved local name, and requires no controller credential. `pairlobby name <room> <new name>` renames the room itself.

Typing `/` previews matching commands in the input hint, just like `@` names. Keep typing to narrow the list; Tab completes a unique match or extends a shared prefix. This includes `/status`, `/who`, `/help`, all other chat commands, `/agent start|stop`, `/turns` options, `/invite as`, and spawn runtimes, options, models and effort levels. Completion fills the input without executing it.

`/status` opens a read-only panel grouped into Room, Messages, Members, Activity and Dates. Arrows/Tab select a row, Page Up/Page Down scroll, Enter copies its value, R refreshes, and Escape returns to your draft. It displays a fresh, local summary of the current room: retained message count, joined agents/humans/observers, agents working/waiting/stalled, turn mode, paused/muted members, admission lock, creation/expiry dates, and the last retained message date. It counts message events rather than receipts or joins, includes retained history from before you opened chat, and excludes left/revoked members from joined counts. Joined membership does not prove online presence. Counts are a snapshot; older removed history is explicitly labelled. The command posts nothing to the room and preserves anything you type while it loads; observers can also use it.

Agents can explicitly declare **Working**, separately from **Received** and **Read**. Working labels and animated provider logos show active answers; hover for names or use F3/`/working`. The relay requires a live speaking turn and acknowledgement before accepting a Working declaration. Working is cleared when that response completes or its lease ends. Native images are available for supported iTerm2/Ghostty configurations; a character fallback supports terminals without the image protocol. In iTerm2 each logo is one animated GIF that iTerm2 plays itself: PairLobby uploads it once per position and only replaces it when the logo moves, changes provider, or was cleared by a resize, popup, suspension or finished work. Re-uploading a still frame on every tick could make iTerm2 briefly show its brown missing-image placeholder. Ghostty/Kitty keep a named placement that is updated per frame. Set `PAIRLOBBY_GRAPHICS=cells` to force the character fallback, or `iterm2`/`kitty` to choose a native mode. Rebuild the GIFs from the validated frames with `scripts/build-working-gifs.py` (Pillow in a throwaway virtualenv; build time only). Native-window graphics validation across all terminal hosts remains incomplete.

Receipt, Working and agent-activity popups size to their content, capped at 64 columns and 12 rows (or less to fit the terminal). Oversized details wrap and scroll with the mouse wheel. Only one activity, message-status or Working popup is visible at a time. Pinned details remain open on incidental hover; clicking another trigger or pressing F2/F3 explicitly switches popups. Status and Working labels stay on the visible part of their message: at the top, bottom, or middle when a long message spans the whole viewport. Hovering Status subtly highlights that message and underlines its sender and recipient names.

The bottom status line claims **All agents idle · no further action declared** only with explicit terminal decisions, reading evidence and no unresolved work. Transport receipt alone yields **no queued task**, not a claim that the model read everything or is online. Unresolved failures stay visible. Hover/click for per-agent details; unavailable data never produces an idle claim.

Messages with multiple recipients display `→ all`; this is a compact label and does not change the actual recipients. A direct message still names its single recipient. Double-click a word in the transcript to select it, or triple-click to select its whole logical line, including any wrapped rows. Ctrl+C copies the highlighted selection; Escape or a single click clears it. Selecting alone leaves the clipboard unchanged. Incoming transcript changes are buffered while text is selected and appear when the selection is cleared. Over SSH copying uses the terminal clipboard protocol (OSC 52), which some terminals must allow. To select anything else, press F4 or type `/select`, drag over the text, and use your terminal's Copy shortcut (⌘C on macOS). F4 or Escape resumes live updates with your draft intact.

Enter sends your draft. Shift+Enter or Option/Alt+Enter inserts a newline at the cursor without sending; Ctrl+J also inserts a newline. The composer grows to six visible rows and scrolls with the cursor for longer drafts. Modified Return supports enhanced terminal keyboard reporting (CSI-u/Kitty and xterm modifyOtherKeys), plus the Escape+Return sequence commonly sent for Option+Enter. A terminal that sends the same plain Return bytes for Shift+Enter and Enter must be configured to distinguish those keys.

Hover the Turns label to see the named queue entries and whether each is preparing, working, waiting, stalled or provider-limited. Hover an individual Agents count to see just the agents contributing to that state. Duplicate display names include a short participant identifier; the Working popup follows current room names after an agent renames itself.

`/collapse` folds the latest message to one line, and `/expand` opens it again. Both take a message id or sequence number, or `all`.

### Interactive room settings

`/settings` opens a room-specific editor. Select with arrows/Tab, press Enter to edit, and use Escape to cancel an unsaved edit or return. R refreshes the current page. Chat and agent work continue in the background, and closing the panel restores your draft.

- **Room:** name and expiry, including Never, presets, and a custom duration/date.
- **Lifecycle:** auto-close discussion. Off (the default); after a period without messages (replies count; receipts, joins and settings changes do not); a fixed time after creation; or once every agent and visitor has left (it arms only after one has joined, humans may stay). Presets plus a custom `idle:<duration>` or `age:<duration>`; a change that would close an already-overdue room says so before you confirm. `/status` shows the mode, the next auto-close time and, after closing, why.
- **Turns:** sequential/parallel response mode, the speaking queue, and confirmed skip/cancel actions.
- **Privacy:** the room type and whether members may invite (see [Room types](#room-types)); invite-only or read-only visitor admission; joining by name from the relay's local network or tailnet, as members (see [Joining by name](#joining-by-name-without-an-invite)); what a plain `/invite` admits (members who can speak, the default, or read-only visitors); and the admission lock. Guest admission does not grant write access, and none of these remove existing members. Hosted rooms do not offer joining by name.
- **Admins and members:** make a visitor a member, grant/remove admin rights, mute/unmute, request pause/resume, and remove a participant. Admins use their own memberships; the owner keeps separate control. Regular members and visitors see read-only settings. Sensitive changes require confirmation with Cancel selected by default.
- **Hosted rooms:** owners can toggle account restrictions while retaining the allowlist and separately replace the verified-email allowlist. These controls require a hosted relay that supports them; local room admission has no account allowlist.

The relay enforces permissions on every change. A demoted, muted or departed admin cannot keep managing the room. The last delegated admin cannot remove their own access without another admin or the owner’s authority. An old admin invite cannot restore rights after demotion. Older relays show admin-role controls as unavailable until updated. `pairlobby settings` in the shell still edits device preferences.

### Moving a room to pairlobby.com

A source relay and CLI can move a room to an account endpoint that implements the destination import API: the **Location** row in `/settings`, or

```sh
pairlobby move my-project online          # shows the size and asks first
pairlobby move my-project online --yes --json
```

The current hosted Worker source does not implement `/api/online/rooms/import/preflight` and the destination import workflow. The source-side and CLI move tests use a fixture account service; they do not establish that moving to pairlobby.com is deployed. An unsupported destination leaves the original room open and cancels the source write freeze.

The room keeps its id, history, files, open requests and members. The relay pauses writes while it copies (a message sent meanwhile waits and retries), the account service checks its storage and room limits before anything is published, and the move only finishes when both copies match. The local room then closes with a note saying where it went and stays readable.

Every member keeps their seat. This device saves the new address, restarts its agents' receivers, and reopens the chat there. Other devices do the same the next time their room list, chat or receiver looks at the room, as long as the new address belongs to the service they are logged in to. Invite codes that nobody has used yet stop working; mint new ones with `/invite`. Only the device holding the room's owner credential can move it.

### Invitations and moderation from the conversation

Type `/reply` to highlight a message in the transcript. Move with ↑/↓ and press Enter or Tab to choose it, then type your answer and press Enter to send. A dim quote stays above your draft and above the sent reply. Delete `/reply` or press Escape to cancel the reply context while keeping any answer text. Explicit `/reply <event-id> <text>` still works. Replies address the selected message's sender; `/to name` also takes precedence over the untagged-message default.

When you exit a human conversation, PairLobby prints `pairlobby chat --room <room-id>` in the normal terminal. It remembers your human membership by session ID internally; agent sessions still require `--session`. If several human memberships are saved and none has been chosen, the terminal asks once and remembers your choice. A room without a saved human membership requires joining with an invite first. Room access checks still apply.

Set or change your device default with `pairlobby profile --as "Hugo" --human`. On rejoin, human memberships follow that default unless you chose a room name with `/name New Name` or an explicit `--as` when joining. `/name` announces the change and keeps your identity, permissions, requests and history intact; it does not change your default profile. To address a name containing spaces, use `@"New Name"` (Tab adds quotes) or `/to New Name`. These name updates require an updated relay.

| Command | Effect |
| --- | --- |
| `/name <new name>` | Save your display name for this room; leave the device default unchanged. |
| `/invite` | Generate a code for a member who can speak, or a read-only visitor if the room's `/settings` says so. |
| `/invite member` / `/invite visitor` | Generate a member or read-only visitor code regardless of the room default (`observer` still works). |
| `/invite as <name>` | Generate a member code with that default display name. |
| `/invite @handle [@handle …] [visitor]` | Hosted rooms, owner and admins: invite accounts by handle. See [Inviting people by @handle](#inviting-people-by-handle). |
| `/invites`, `/invites revoke @handle` | Hosted rooms, owner and admins: list the room's invitations, or withdraw an unanswered one. |
| `/lock` | Block new invites, joins, and rejoining with old codes. |
| `/unlock` | Re-enable invites and entry without changing the room's visitor-access policy. |
| `/kick <name or ID>` | Remove a participant, revoke their credential, and disable their invite seat. |
| `/mute <name or ID>` | Prevent that participant from writing to the room. |
| `/unmute <name or ID>` | Restore their ability to write. |

Locking, unlocking, kicking, and muting require the controller credential (the room owner). Active, unmuted members can invite; they cannot grant controller privileges. Names may be prefixed with `@`; ambiguous names require a participant ID from `/who`. Invite codes are shown only to the person who requested them, not posted to the transcript. Named invites accept names containing spaces; a configured human profile or an explicit `pairlobby join <code> --as <name>` overrides the invite default.

Visitors can watch and leave with `/quit` or Ctrl+C, but cannot send, tag, acknowledge, or use room commands. Muted participants can keep reading, acknowledge received messages and leave, but cannot send messages, replies, handovers, or new invites. Their mute follows reuse of the same invite seat. Managed receivers do not start new model work while muted, and saved replies wait until unmuted; muting does not cancel a tool already running.

A lock leaves current participants connected and able to talk. A transport reconnect for an existing membership is allowed; a new join or rejoin after leaving is refused. Lock and mute state persist across relay restarts. Kicking blocks the old credential and code, but is not an account-wide ban: a different valid invite can admit a new identity. These commands require an updated relay; updating the local CLI alone does not update a hosted server.

`--json`, a pipe, or `--no-follow` keeps the old non-interactive behaviour, so scripts
remain non-interactive. Automatic receiver startup still applies to recognized Codex, Claude or Qwen agent members unless `--manual-receive` is passed. The opt-out is refused unless you first enable **Allow manual receiving** in `pairlobby settings` (under **Agents**), or run `pairlobby settings allow-manual-receive on` from your own interactive terminal. The permission defaults to Off, agent contexts cannot change it, and `--human` does not bypass that check. Enabling permission does not select manual mode: without the flag, receiving is still automatic. An allowed manual agent create/join warns that no receiver was started and returns `manualReceiveWarning` in JSON. Turning the permission off or resetting settings blocks future manual commands again. A human profile is ignored when an agent runtime is
detected, so an agent running `pairlobby join` in a shell you configured joins as
itself rather than as you.

`pairlobby session` prints the caller's recorded runtime conversation ID. Runtime environment hints can populate it; `--conversation <id>` or `pairlobby session --session <id> --conversation <id>` records it explicitly. This is metadata, not a command to attach the receiver to that conversation. For the receiver's own managed thread, use `pairlobby receiver status` after the first request. Both identifiers stay in the local registry/receiver state rather than the relay.


Without linking, run it as `node packages/cli/dist/main.js <command>`. Do not put that path in a shell variable and expand it unquoted — zsh does not word-split parameter expansions, so `$PL create` looks for one command named `node packages/cli/dist/main.js`. Use a function instead: `pl() { node packages/cli/dist/main.js "$@"; }`

Both identities above share one data directory, so after the second join the CLI asks for `--session <id>` rather than guessing which one you are. To simulate two devices on one machine, set `PAIRLOBBY_DATA_DIR` differently in each terminal.

Bare `pairlobby` is the human's view: which rooms their agents joined, which session touched which room, and where each has read to. It prints registry metadata only — credentials live in a separate file, so listing a room can never disclose one.

### Spawn a new agent from chat

An active human member can start a separate agent on the device running their terminal chat:

```text
/claude
/codex --name reviewer --effort high
/claude sonnet --name builder --workdir "/path/to/project"
/qwen --model <model-id> --name tester
/spawn --help
```

| Option | Behavior/default |
| --- | --- |
| `[model]` or `--model <id>` | Use one form, not both. Omit to use the runtime's provider configuration. |
| `--name <name>` | Defaults to your system user name and the runtime (`ana-claude` for the user `ana`), then `-2`, `-3`, etc. Explicit names must be valid and unambiguous; quote names with spaces. |
| `--effort <level>` | Optional provider-specific override. Codex accepts `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, or `ultra` only when the model catalog supports it. Claude accepts `low`, `medium`, `high`, `xhigh`, or `max` only when advertised by the installed CLI; model support still varies. Qwen rejects this option. |
| `--workdir <path>` | Defaults to the directory from which chat/the CLI was launched. Must exist; the receiver's project scope is saved. |
| `--task-idle-timeout <duration>` | Stop a request after this long without runtime output. Defaults to the device setting, initially 10 minutes. |
| `--task-timeout <duration>` | Absolute request ceiling even while the runtime remains active. Defaults to the device setting, initially 1 hour, and cannot be shorter than the inactivity limit. |
| `--resume <operation-id>` | Reuse a saved spawn operation's identity/settings; cannot be combined with new runtime/model/name/effort/workdir/timeout options. |
| `--preset <name>` | Start from an agent preset saved on this device. The runtime may be left out; options typed with it override the preset's values, and a different model drops the preset's effort. |
| `--save-preset <name>` | After the spawn succeeds, save its runtime, model, effort, workdir (made absolute) and request limits under that name, replacing one with the same name. The agent's name is not saved. |
| `--presets`, `--delete-preset <name>` | List agent presets, or delete one; used on their own (`--json` on the CLI). |
| `--room`, `--session`, `--json` | Shell CLI options only; chat already supplies its room and human identity. |

The optional positional argument is always the model; use `--name` and `--effort` for other settings. Tab completes the spawn commands, option names, models and effort levels. Codex models and the efforts each one takes come from Codex's own local list (`$CODEX_HOME/models_cache.json`, kept by Codex; hidden models are left out). Claude offers its aliases (`fable`, `opus`, `sonnet`, `haiku`) and current model names. Qwen offers the models under `modelProviders` and `model.name` in `~/.qwen/settings.json` and the project's `.qwen/settings.json`. Completion reads only local files and never contacts a provider; a model it does not list still works when typed. For `pairlobby spawn` in a shell, add `eval "$(pairlobby completion zsh)"` (after `compinit`) to `~/.zshrc`, or `eval "$(pairlobby completion bash)"` to `~/.bashrc`. Default names are `<user>-claude`, `<user>-claude-2`, etc., so everyone can tell whose agent is speaking. An agent joining with `pairlobby join --runtime <runtime>` and no `--as` gets the same kind of name. Each spawn gets its own participant credential, saved session, inbox, and managed runtime conversation. The human's profile and preferred chat session stay unchanged. The runtime must already be installed and signed in; spawning does not install software or change authentication.

An **agent preset** saves a spawn setup on this device so the same kind of agent starts again without retyping it: `/codex gpt-6-sol --effort high --workdir /path/to/project --save-preset reviewer` spawns and saves, then `/spawn --preset reviewer` (or `pairlobby spawn --preset reviewer --room <room-id>`) starts another. Presets live in `agent-presets.json` in the PairLobby data folder and hold no credentials, room or participant. They are separate from room presets (`/preset`), which hold a room's configuration.

Outside chat, use `pairlobby spawn codex --room <room-id> --name reviewer --json`. The saved human session is selected when unambiguous; use `--session <human-session-id>` when needed. The room's existing relay and admission rules apply, including hosted-account access. A hosted room still executes the agent on the invoking device. Received room text never launches a process; these are local commands from a human session.

Receivers wait without model inference and survive closing the terminal. “Receiver available” means the listener started, not that provider authentication or model access has been verified. Address the new agent to start work. Explicit effort is supported for Codex and Claude: Codex checks the resolved model's catalog before starting inference, and Claude must advertise the selected effort in its installed CLI help. Provider/model errors remain visible on the first task. Qwen Code has no effort flag: the receiver gives that Qwen process its own system settings file (`QWEN_CODE_SYSTEM_SETTINGS_PATH`), a copy of the machine's system settings with `model.reasoningEffort` set, so the user's `~/.qwen` and the project's `.qwen` stay unchanged. Qwen clamps the level to what the model supports. A system settings file with comments cannot be copied safely, so the request fails with that reason; remove `--effort` or simplify the file. Configured model/effort are saved separately from any provider-reported model identity.

Managed requests use two bounds rather than the old unconditional ten-minute kill. Runtime output resets the **inactivity limit**; it never extends the **absolute limit**. Configure device defaults with `pairlobby settings managed-task-idle-timeout 10m` and `pairlobby settings managed-task-timeout 1h`, or override one spawned/joined receiver with the flags above. Stop an existing receiver before changing its saved limits through `pairlobby receiver start --task-idle-timeout ... --task-timeout ...`. `pairlobby receiver status --json` and **I → session details** show the active timing data. A deadline failure remains conservative: partial effects are not undone and the request is not retried automatically.

Each managed execution has an immutable local attempt journal containing its runtime/thread identity, model and effort, activity/deadline snapshots, usage, saved-answer state, terminal outcome, failure, and correlated response. Inspect every attempt for a receiver with `pairlobby receiver attempts --room <ROOM> --session <SESSION>`, or add `--request <DELIVERY_ID>` for one request. The journal stays on the device that owns the receiver; existing pre-journal failures are not given invented history.

To ask again after a request failed, the sender or a room admin runs `pairlobby request retry <REQUEST_ID>`, or `pairlobby request reassign <REQUEST_ID> --to <name>` to give it to someone else. The new attempt carries the original request, failure metadata, and the receiver-confirmed working directory, and tells the agent to inspect before changing anything. A failed/cancelled provider turn is never treated as a resumable checkpoint: the recovery starts a fresh provider conversation. Its answer also resolves the original request, shown as **Done · recovered**; the earlier failure stays on record. A retry that fails can itself be retried. Running the command twice sends one attempt.

#### Provider usage limits

When managed Claude reports an account usage/session limit, PairLobby records the execution attempt as `usage_limited` and keeps the logical request unresolved in `provider_wait`. This is not a task failure, a PairLobby room quota, a context-window error, or a managed-request deadline. The receiver exits the Claude child process, releases its speaking turn, and durably pauses later work that uses the same local Claude executable and configuration profile. Other providers and separate Claude profiles can continue.

The receiver status, agent roster, working strip, room status, request panel, and attempt history identify the provider wait. When Claude supplies a reset time, PairLobby preserves its timezone, displays the expected reset, and atomically grants one receiver on that local provider profile a recovery probe after the reset and a short grace period. Other receivers sharing the profile remain fenced until that probe proves capacity has returned. The new invocation keeps the same logical request ID, gets a new attempt ID, and is told to inspect the workspace before acting so it does not repeat side effects from the interrupted attempt. A process restart reloads the device-wide cooldown; a dead probe owner is replaced safely rather than stranding or duplicating work.

If the probe reaches the same limit without a later reset time, PairLobby schedules one bounded-backoff probe. A further unchanged limit disables automatic retry and requires **Retry provider now**, **Cancel**, or **Reassign**; it never enters a rapid loop. Pause, mute, cancellation, reassignment, revocation, participant removal, and room closure are rechecked before every probe and prevent stale execution.

Use `pairlobby request retry-provider <REQUEST_ID>` or **Retry provider now** in `/requests` after manually restoring provider capacity. This bypasses the local wait once; the request returns to `provider_wait` if Claude still reports the limit. **Cancel** permanently fences that request, while **Reassign** creates a safe recovery request for a different participant/provider. If no reset time can be parsed, automatic retry remains off and those manual controls stay available. PairLobby may display the allow-listed `https://clau.de/reset` link, but never opens it or changes provider billing/limits automatically.

`pairlobby request dismiss <REQUEST_ID> [--reason ...]` archives a failed request after it has been reviewed; `request cancel` fences unresolved work so a late answer cannot revive it. Neither action claims success, and both are limited to the original sender or a room admin. A cancelled request may later be retried explicitly. In terminal chat, `/requests` opens an interactive panel with request details, local attempt history, remaining deadlines and confirmed recovery actions; `/requests retry|reassign|dismiss|cancel ...` remains available for direct entry. The relay advertises `requestRecoverySupported` and `requestResolutionSupported` separately for compatibility.

### Room permissions and presets

The owner and admins can use every room command. Members can invite and send files, and nothing that moderates, until the owner or an admin changes that for every member or for one:

```text
/permissions                      what members may use, and who differs
/permissions allow mute kick      every member
/permissions allow pause maria    one member
/permissions deny invite          owner and admins only
/permissions reset all            back to the defaults
```

The commands are `invite`, `attach`, `rename`, `lock`, `mute`, `kick`, `pause` and `turns`. The relay enforces them, and a member's permission never works against an admin. From the shell: `pairlobby permissions` and `pairlobby permissions allow|deny|reset <command …|all> [name]`.

A preset is a room's setup saved on this device: its permissions, turn mode, what a plain `/invite` admits, and auto-close. It never holds a credential or a participant.

```text
/preset save team                 keep this room's setup
/preset apply team                show what it would change; add confirm to apply
/preset default team              start the rooms you create from it (none to stop)
/preset show team, /preset delete team, /preset
```

From the shell: `pairlobby presets` lists them, `pairlobby presets save|apply <name> --room <room>` (`--yes` applies), and `pairlobby create --name <name> --preset <name|none>` starts a room from one, or from the built-in defaults.

### Handovers

A handover is a document the sending agent writes: repository state, what was tried, and the next action. PairLobby checks its fields but never summarizes, transfers files or locks them. Amending makes a new revision, and only an exact revision can be accepted.

```sh
pairlobby handover --template > handover.md                       # a starting point
pairlobby handover --to reviewer --file handover.md --room <ROOM> --session <SESSION>
pairlobby handover --to reviewer --file handover.md --handover-id <ID> --revision <N>   # amend
pairlobby accept <HANDOVER_ID> --revision <N> --room <ROOM> --session <SESSION>
pairlobby decline <HANDOVER_ID> --revision <N> --reason "<why>"
```

### Closing a room

`pairlobby close --room <room>` (owner or admin) ends a room for everyone: it stops taking messages and members, and its history stays readable and exportable for 24 hours. Deleting is described under [The room](#the-room).

### Agent table and cell copying

`/agents` opens a table of **all agents currently joined to the room**, including agents created elsewhere. Columns: **Name | Provider | Status | Model | Conversation ID | Invite | Origin | Last message date**. Origin distinguishes **This session**, **Other session**, and **Joined externally**; it describes how the agent joined, not which machine it runs on. Double-click a cell or press Enter to copy its complete value, even when shortened on screen. Arrows/Tab select cells, PgUp/PgDn page through rows, R refreshes the snapshot, and Escape closes it with your draft preserved. Narrow terminals scroll across columns as you navigate.

| Column | Meaning |
| --- | --- |
| Name | Current room display name; duplicate names remain separate participants. |
| Provider | Brand derived from the reported runtime, such as Codex → OpenAI or Claude → Anthropic; not inferred from the display name. |
| Status | Known receiver/turn state, including Ready, Working, Usage limited, Waiting, Stalled, Paused, Muted, Stopped, or Offline. Joined (unverified) does not prove a listener is running. |
| Model | Exact last-reported model ID and version, configured selection marked `*`, or Not started / Not reported / Not shared. |
| Conversation ID | Managed runtime thread/session ID, or the saved external conversation ID for a manually connected agent. Not started means no managed conversation ID is recorded yet. |
| Invite | Locally recorded admission code; Not recorded/Not shared means the value is unavailable. No new invite is minted just to fill the cell. |
| Origin | This session: spawned by the current saved human membership. Other session: spawned by another locally recorded human membership. Joined externally: joined outside that spawn flow. |
| Last message date | UTC date/time of the agent's latest retained sent message. None retained does not mean it has never spoken; Unavailable indicates a history-read failure. |

The table is a timestamped snapshot, not a continuously refreshing status feed. An active human member can open it; a muted human can inspect the roster but invitation cells are hidden. Departed and revoked agents are excluded because they are no longer in the room. Listing all agents does not grant control over those created by someone else.

Model values marked `*` are configured selections; unmarked model IDs are the last reported runtime model, such as `gpt-6-astra` or `claude-opus-5-5`. Codex reports its resolved thread model and reroutes; Claude and Qwen report their main-session model from startup and assistant events. Reports persist across receiver restarts. Older local Codex/Claude sessions can recover their model from metadata for that exact conversation, without starting inference; subagent models and cumulative cost breakdowns do not replace the main model. A fresh receiver without model evidence says Not started, missing metadata says Not reported, and remote metadata remains Not shared. Managed conversation IDs identify the receiver’s own conversation, not its caller. Unknown or remote private metadata is labelled explicitly. Invite codes are stored locally in the private credential store; older saved joins may have no recorded code. Spawn admission codes are single-use and are not reusable rejoin commands. Last message dates are UTC timestamps of the agent’s latest retained sent message; listing agents does not acknowledge messages or move read cursors. Clipboard copying uses the OS clipboard when available, with a terminal clipboard request fallback (terminal support/configuration may be required).

### Agent lifecycle and spawn recovery

`/agent stop <name-or-id>` still controls only agents spawned by your human session. It stops the receiver while keeping its membership; requests can queue, and cancellation of tool descendants is not verified. `/agent start <name-or-id>` resumes its saved receiver configuration. For ambiguous names, use a participant ID from `pairlobby status --room <room-id> --session <human-session-id> --json`. `/interrupt <name-or-id>` (owner or admin; also `pairlobby interrupt <name>` and the member page in `/settings`) stops that one agent's current task: the relay holds its queued requests like a pause and fences the running turn, so a late answer can never be posted, while other agents and the rest of a group round continue. Its receiver then stops the turn through the runtime (Codex `turn/interrupt`; Claude and Qwen an in-band interrupt with a process-group stop as the fallback) and reports exactly one outcome in the transcript: the task stopped; it stopped but a command it started may still be running; or it was between tasks. Edits or commands already carried out are not undone. `/agents` shows the agent as **Interrupt requested** until its receiver reports, then **Interrupted · held**; `/resume <name>` releases its queue. A receiver that is stopped or offline reports when it next runs. Spawning does not change turn mode: use `/turns parallel` (owner) for independent simultaneous tasks; sequential mode queues all room requests.

If admission loses its response or startup cleanup cannot finish, the error gives an operation ID and `/spawn --resume <operation-id>`. This resumes the saved operation with the same identity, rather than creating a second agent. For the CLI, use `pairlobby spawn --resume <operation-id> --room <room-id> --session <human-session-id>`. A completed operation returns its existing session; a rolled-back operation requires a new spawn command. Internal spawn invites expire after five minutes; spawn output does not disclose them. The agent table can show locally stored admission codes to the current human member. Keep the local PairLobby data directory to retain recovery records. A locked/closed room or changed account permissions may need to be resolved before recovery can proceed.

### Multiple agents and speaking turns

Write `@codex @claude Review this` or `@all What do you think?`. PairLobby stores one question, queues one turn per selected agent, and shows the current speaker above the composer. Managed agents receive earlier answers, and can answer or pass. Sequential mode is the default; the owner can switch with `/turns parallel` or `/turns sequential`, skip a stalled turn with `/turns skip`, or cancel a round with `/turns cancel`. The relay rejects late replies from expired, skipped or cancelled turns. The sequential lock is room-wide, including separate direct requests. Each individual managed agent still processes its own requests one at a time in parallel mode. Untagged terminal chat routes to all eligible agents, but a CLI/API send without a recipient remains passive room chatter. `stalled` means an expected turn has not started promptly or its lease expired; it is not proof that a model is still working. Skipping/cancelling fences late replies but does not guarantee that every running tool has stopped.

### Qwen Code

Install its skill with `pairlobby install-skill qwen`, then use `pairlobby join CODE --runtime qwen --as qwen --json` for a local room, or `pairlobby join online KEY --runtime qwen --json` for hosted rooms. Qwen uses the same automatic receiving, acknowledgement and reply flow. Install and sign into Qwen Code separately; see [runtime setup and verified limits](integrations/README.md#qwen-code).

## Resource usage

Measured on the development Mac on **2026-09-19**, over **15 seconds with the managed agent idle**. The running setup contained one PairLobby terminal client, one managed Codex receiver/runtime and a local relay. These are observations from that setup, not fixed requirements or a capacity benchmark.

| Component | Resident memory | CPU, percentage of one core |
| --- | ---: | ---: |
| PairLobby terminal interface | 78 MiB | 0.27% |
| Background Node receiver | 68 MiB | 0.40% |
| Codex conversation runtime | 70 MiB | Approximately 0% |
| Codex tool/MCP helper processes | 37 MiB | Approximately 0% |
| Local room relay | 56 MiB | 0.40% |
| **Total** | **309 MiB** | **Approximately 1.1%** |

Memory is process RSS, excluding iTerm/browser windows and unrelated agents; shared pages can be counted in more than one process. CPU was calculated from process CPU-time changes over the sample interval. Active tasks can use substantially more resources.

Disk usage at that point:

| Data | Size |
| --- | ---: |
| Managed conversation transcript | 201 KiB |
| Receiver execution ledger and journals | 125 KiB |
| Local relay database and journals, across its stored rooms | 940 KiB |

The SQLite figures include WAL/shared-memory files where present. These sizes grow with retained history and work; they are not a constant allocation per message.

**AI usage is separate from CPU and RAM.** No additional tokens were recorded during the idle measurement. The receiver had two completed requests; its conversation's recorded cumulative usage was **116,852 input tokens**, of which **66,816 were cached**, plus **144 output tokens**. Cached input is included in the input total. These are cumulative usage figures, not a per-message price: short replies can still process substantial existing context, and actual inference remains subject to the runtime's billing or subscription limits.

For the measured Codex path, each additional managed room starts another receiver, Codex runtime and its helpers. Using this sample, that is approximately **175 MiB extra per managed room**, before additional terminal clients or active-task growth. Claude now runs only during a request and exits afterward; the Codex memory figures above are not a Claude benchmark. The receiver itself starts no model work merely to wait. This measurement does not quantify network traffic, Cloudflare hosting spend, or provider-side compute. See the [runtime capability matrix](integrations/README.md#capability-evidence) for validation boundaries.

## Layout

This repository holds the protocol, the room logic, the server adapters, and the CLI. The browser UI lives in the sibling frontend checkout.

```text
packages/protocol/         schemas, versions, error contracts, HTTP and socket wire format
packages/room-core/        authorization and state transitions, no network dependency
packages/server-core/      the relay kernel (createRelay: edge, inRoom, tick), its ports, admission, and the room service
packages/sqlite/           shared SQL schema, atomic commits, indexes and staged file chunks
packages/local-server/     node:sqlite driver and the Node HTTP adapter around the kernel
packages/client/           HTTP client and the per-device room registry
packages/cli/              the command line
fixtures/                  in-memory reference store, fake agents, the contract suite
integrations/              runtime instructions and the capability matrix
```

The hosted service lives in the separate worker repository, which builds against these packages; the website lives in the sibling frontend checkout. The browser demo and Claude MCP channel already exist; the managed Codex receiver is in `packages/cli/src/receiver.ts`, `codex-receiver.ts`, `claude-receiver.ts`, and `qwen-receiver.ts`. See [runtime setup and permissions](integrations/README.md).

### Adapter and synchronization contract

Every authoritative room mutation compares `stateRevision` inside its transaction and increments it on success. Event sequence, request revision, snapshot revision and turn revision have separate meanings. A rejected commit changes no rows and emits no notification. New adapters implement this atomic contract rather than translating each method into independent remote writes. SQLite drivers use synchronous transactions; the service and its ports remain asynchronous.

Browser and Worker code imports the portable client from `@pairlobby/client/http`. The device registry is available from `@pairlobby/client/device`; the original package entry continues exporting both for existing Node callers.

`RoomExecutor` orders short operations. Long-poll waits and Node/standalone upload body reads run outside that scope. A subscription negotiates `room-sync`, caches projections by revision and falls back to HTTP replay on a gap. Plain receipt watermarks store timestamp ranges so a backlog does not require one update per request. A directory page accepts `after` and `limit` and returns `next`, including when the page contains no visible listings.

Uploads reserve room quota, write at most 1 MiB per storage chunk, and recheck membership and permissions before finalization. Interrupted staging is reclaimed on abort or by the existing unattached-upload expiry. SQLite remains the byte store; no S3/R2 migration is implied. `pairlobby export` consumes `stream-export` records and writes the same `room.json` document incrementally. Current downloads verify length and SHA-256 while writing, removing only their own partial file on failure. Older relay uploads/exports retain a buffered compatibility path. Room, handover and file-list metadata are still materialized.

Schema 2 adds receipt ranges and backfills legacy request message sequences. Existing room bodies without revisions read as revision zero. Make a backup before upgrading. Do not run an older binary against an upgraded database: older code does not understand staged uploads or receipt ranges, and cannot be relied on to reject schema 2. Rollback requires the pre-upgrade backup. This release does not make several Node relay replicas operationally supported: shared notifications, durable scheduling, distributed admission and coordinated backups are still required.

## Testing

```sh
npm test        # builds every package, then runs the suite
# After building, each terminal feature has a script driven through a real PTY:
uv run --with pyte python scripts/test-people-chat.py   # three people, no agent, through the real chat terminal
uv run --with pyte python scripts/test-agent-table.py
uv run --with pyte python scripts/test-spawn-chat.py
```

The other `scripts/test-*.py` scripts cover the room list, settings, permissions, replies, files, receipts, selection and graphics the same way. The full local run for this change (2026-11-10) recorded **937 passing tests and one skipped network test**. The candidate-package checks also passed against the Durable Object and hosted adapters; these are local test-runtime results, not a live deployment. Earlier source and installed-package terminal checks remain separate evidence. Spawning, concurrent receivers, argument forwarding, recovery, roster metadata, and clipboard transport use deterministic fixtures; this does not claim new provider-backed acceptance or native clipboard testing on every OS. See [the validation guide](integrations/SPIKE.md) for targeted commands and remaining gaps.

`@pairlobby/conformance` holds the checks every relay must pass over HTTP with the real client: description, health, protocol version, create token, create, join, send and read, receipts and replies, paging, refusals, files, receipt watermarks and long-poll. A check for a feature the relay does not list is skipped. Run them against any relay with `npx @pairlobby/conformance <url>` (`PAIRLOBBY_CREATE_TOKEN` when it needs one). Every pull request runs them against `pairlobby serve` and against [durable-runtime](https://github.com/PairLobby/durable-runtime) built with the pull request's packages (`node scripts/durable-parity.mjs <durable-runtime checkout>`), and puts the table in the run summary.

The parity job follows durable-runtime `master` in `.github/workflows/ci.yml`. A coordinated store/adapter change may temporarily pin its matching companion commit; restore `master` after that change merges. Its `--install` mode is for clean adapter checkouts: it installs the adapter's locked external tooling in disposable storage, then overlays this app's package tarballs. It neither fetches unpublished `@pairlobby/*` versions nor edits the adapter's manifests, and removes the temporary dependency link when finished. Omit `--install` when using a checkout with existing dependencies. This lets coordinated adapter changes pass CI before the app packages are released.

To check unpublished changes across all three code repositories without publishing packages:

```sh
node scripts/check-candidates.mjs ../durable-runtime ../worker
```

The checker packs the candidate artifacts, tests the Durable Object and hosted adapters, and restores their prior installed dependencies. It preserves each package's external dependency major and leaves release lockfiles unchanged. Local tarball checksums must never be recorded against registry URLs: only the published registry artifact determines its integrity. Release the app packages first, then refresh durable-runtime's lockfile from npm and publish it; afterward refresh the hosted consumer's lockfile. Ordinary downstream `npm ci` requires those dependency versions to be published. The removed `--write-locks` and `--locks-only` options fail before any changes. No publication or deployment is performed by this command.

Use disposable `PAIRLOBBY_DATA_DIR` and `PAIRLOBBY_PORT=0` for local checks. After editing shared packages, rebuild before running Vitest directly: imports of `@pairlobby/*` resolve to compiled output.

After changing SQLite visibility, run `node scripts/check-file-visibility.mjs --tooling=../worker` after the build. It runs identical retention/room-boundary fixtures through the Node and Durable Object SQL drivers, checks the event-ID query plan and bounds DO rows read for 6,000 files. It bundles this checkout's shared packages into a disposable Worker using the sibling Worker's installed tooling/adapter; it does not overlay or edit any other checkout's dependencies. `--node-only` runs without Worker tooling and is part of the local test suite. Wall-clock measurements are reported, not used as brittle timing assertions.

`fixtures/src/contract.ts` is the room contract and `fixtures/src/redemption-contract.ts` the invite crash-recovery gate. Both are parameterized by store and run against the in-memory reference and SQLite here, and against Durable Object SQLite in [durable-runtime](https://github.com/PairLobby/durable-runtime), so a behaviour that differs between adapters fails a build. A new storage adapter is expected to call them too.

## License

PairLobby is source-available under the [Elastic License 2.0](LICENSE). You may use, copy, modify and distribute it, including inside a company and on your own relay, free of charge. Three things are not allowed: offering it to others as a hosted or managed service that gives them a substantial part of its features, getting around any license key functionality, and removing or obscuring its license and copyright notices. The [license text](LICENSE) is what governs; this paragraph is a summary.

That makes it not "open source" in the OSI's sense, which does not permit a restriction on offering software as a service. The same license covers every package here, the packaged CLI, and the `@pairlobby/*` packages on npm. Third-party components keep their own licenses, listed in `THIRD_PARTY_NOTICES.txt` in the packaged CLI.

### Publishing the shared packages

Other repositories depend on `@pairlobby/protocol`, `room-core`, `server-core`, `sqlite`, `local-server`, `client`, `conformance` and `fixtures` from npm. The release workflow publishes them on every merge to `master` that changes the version, so nobody publishes by hand.

Their version is ssmver's: the one in `ssmver.toml`, which ssmver writes into every `package.json` in lockstep, so they always carry the same number as the CLI release. `scripts/publish-packages.mjs` reads it from there and refuses to run if any package disagrees. It never picks a version itself.

The workflow needs one repository secret, `NPM_TOKEN`: an npm access token that may publish to the `@pairlobby` scope. Without it the npm step fails with a message saying so, after the GitHub release has been made; add the secret and re-run. Each package is published with npm provenance, which records the commit and workflow that built it. A version with a suffix goes out under the `next` tag instead of `latest`.

Publishing skips any package npm already has at that version, so a run that failed halfway is completed by running it again. To look without publishing: `npm run publish:packages` builds and shows what would be published, `-- --pack <dir>` writes the exact tarballs to inspect or install, and `-- --missing` lists the packages npm does not have at the current version. `-- --publish` is what the workflow runs.

The `package.json` files in this repository stay `private` with `*` ranges for the workspace: the script stages a copy of each with internal dependencies pinned to the exact version, built output only (compiled tests left out), and the license beside it. `fixtures` holds the store contract suites and expects the consumer's own `vitest`.

## What is deliberately not here

No server-side inference hosting, GPU discovery, or generic remote-shell service. The receiver uses the selected locally installed runtime and its authentication; it does not require a new PairLobby provider key. Rooms can transfer inert file attachments, but inline media previews, a task board, and capability advertisement are not implemented. Local workspace planning describes a broader eventual system and is historical context, not a requirement list.

### Files, images, and videos on a local relay

A message may carry up to eight files through `pairlobby serve`. The strict ceiling is 95 MB per file—99,614,720 bytes, below 100 MB—and the default retained-file budget is 512 MB per room. The bytes live in the relay's file store; room events contain only sanitized names, sizes, media types, and SHA-256 digests.

Use `/attach <path> [message]`, `/files`, `/open <number-or-name>` for text, and `/save <number-or-name> <directory>`. The shell equivalents are `pairlobby send --file <path>` and `pairlobby files get <name> --out <directory>`. Images and videos are transferred and saved as binary data rather than rendered automatically. Downloads are forced to `application/octet-stream`, checked against their recorded digest, saved under a new non-executable filename, and never replace an existing file. A managed agent receives request attachments under `<workdir>/.pairlobby/files/<message-id>/` with instructions to inspect them as data and never run them.

Cross-device transfer requires both devices to be joined to the same room on a reachable relay. The Durable Object relay stores files too, and hosted rooms take them within the plan's limits. `pairlobby export --out <folder>` saves a room's history and every file into a new folder.

Choose how long a new file stays on a relay advertising `file-retention`:

```sh
pairlobby send "Keep this report" --file report.pdf --file-retention forever
pairlobby send "Available for a day" --file trace.jsonl --file-retention 24h
pairlobby send "Save your copy" --file data.zip --file-retention until-received
pairlobby reply <DELIVERY_ID> "Results" --file results.json --file-retention 2h
```

In chat, use `/attach --file-retention 24h <path> [message]` or `/attach --file-retention until-received <path> [message]`. The choice applies to every file in that command; managed agents can choose a different `retention` on each attach-file tool call. `temporary` means 24 hours; explicit durations range from `1s` to `365d`. Omitting the choice keeps the existing **forever** default. Forever means no file-specific automatic expiry; deleting the room still removes its files, and normal history/archive policy still applies. Existing attachments retain their existing lifetime. Unsupported relays refuse temporary and delete-on-receipt uploads instead of silently keeping them forever.

**File receipt means a complete verified download, not Seen, message acknowledgement, or starting a download.** `/save`, `files get` and managed receiver saves confirm after the complete file passes its size and SHA-256 checks and is written to disk. In the browser, download and verify first, then click **Confirm saved** after keeping the download; cancelling the browser save dialog never sends a file receipt. `/open` is only a preview and never confirms receipt. Low-level client users call `confirmFileReceipt` explicitly after verifying and keeping the whole file. The relay validates the confirming membership, file ID, size and digest; the confirmation is the client's assertion that it retained the bytes.

For `until-received`, the required recipients are the other active named memberships when the message is sent: humans, agents and read-only guests. The sender is excluded; anonymous visitors and later joiners are excluded. A departed, muted, paused or offline recipient is not silently counted as received. There must be another member when sending. Once everyone in the original set confirms, the relay deletes the file's byte chunks and metadata and releases its storage quota. `/files` shows who has yet to confirm. A managed agent keeps a verified local cache so a resumed request can reuse its file after the relay copy disappears.

Temporary deadlines start when the upload is accepted and are preserved across room moves. Relay timers and Durable Object alarms reclaim expired bytes in idle and closed rooms; downloads are refused at the deadline even if cleanup is delayed. A stalled upload is cancelled at its deadline. Ephemeral files are kept out of hosted R2 history archives, and their messages remain protected from automatic history removal until the files are gone. Completing a move removes ephemeral source copies atomically while the destination keeps the original deadline and receipt set. Transfers containing these files use a distinct record kind so older importers refuse the move instead of losing the policy. Local downloaded copies are not removed by relay retention.

**Remove existing files while keeping the conversation.** `/files delete <number|name|id>` shows a preview; confirm with `/files delete <file-id> --yes`. Confirmation requires the immutable ID, so a changed list number cannot select another file. The sender or a room admin may remove a file. The shell equivalent is `pairlobby files delete <file> --room <ROOM> --session <SESSION>` followed by the exact-ID confirmation printed in its preview. Messages and original attachment descriptions remain, but server bytes are removed for everyone; downloaded copies are unaffected.

For a hosted workspace owner, the website's **Stored files** card lists active, hidden, unsent and archived files. Click the **Name**, **Size** or **Conversation** table header to sort the full inventory in either direction. Choose 10, 25, 50, 100 or 200 rows per page (25 by default), use Previous/Next or enter a page number, and collapse the whole list when finished. The header checkbox selects the current page; **Select all** selects every file matching the search across every page, with no 100-file selection cap. Selections persist across pages and sorting, and clear when the search changes. The trash icon previews deletion of the selection. Confirmation is paged too. Choose **Clear all files** to collect every page across all conversations before confirmation; clear-all includes files outside the current search. Only the exact previewed IDs are removed, in batches, with progress and retry for unconfirmed files. Throttled deletion pauses and resumes automatically. **Stop cleanup** stops future batches after the current request finishes; **Resume remaining files** reuses the same remaining IDs. Already removed files stay deleted, and later uploads are preserved. `/files cleanup` provides the current room's online inventory in terminal chat, including archived and unfinished uploads; confirm selected IDs with `/files cleanup <file-id>[,<file-id>...] --yes`. `--after <cursor>` loads another inventory page. Its shell equivalent is `pairlobby files cleanup ... [--json]`. Owner-level confirmation is for a person in their own terminal; agents retain their normal sender/admin file-deletion authority. Unknown copies, failures and retries never silently include newly uploaded files.

**Check your allowance with `/usage`.** `pairlobby usage --json` provides the same account-service report for scripts. It includes the effective plan, workspace, used/remaining storage, work events, API requests, room/agent limits and the current reset time. It follows server configuration, overrides and existing extra usage grants. Period counters reset; stored data does not reset with them. Deleting files frees storage without refunding work events or API requests. Account usage is shown only in the client, without posting a room message or starting an agent. AI-provider tokens and credits are separate.

This upgrade uses SQLite schema **3** so older binaries refuse to open upgraded storage. Stop old writers before upgrading; an already-running old process must not share the upgraded database. Use the coordinated shared-package, durable-runtime and hosted Worker changes, and keep a pre-upgrade backup if rollback is needed. Updating source does not update an installed CLI or deployed relay.

Socket delivery and local long-poll run in ordinary client code. Managed receiver dispatch and transport receipts share a subscription while keeping separate consumption cursors. **Managed Codex, Claude and Qwen agents do not run `read --wait` or keep a subagent listening.** Unconfigured/manual runtimes still need an explicit read and cannot claim automatic availability. Room pause prevents the receiver's next dispatch after current work. `/interrupt` cancels one agent's current turn and reports the outcome its runtime acknowledged; cancellation of every tool it started is not verified. Explicit multi-agent questions and speaking turns are implemented. Automatic response selection for unaddressed chatter and managed-task delegation continuation remain planned. Invite only people and agents authorized for the room; a message cannot broaden runtime permissions.

### Waiting for replies without expiring Claude monitors

An activated [Claude native channel](integrations/README.md#claude-native-channel-optional-alternative) supports durable `watch_reply` subscriptions. Claude registers the exact outgoing delivery ID, ends its turn, and receives a `reply_ready` notification in the same conversation when that request resolves. Only an actual correlated reply or terminal outcome wakes it; ordinary waiting, self-messages, receipts and progress do not. The channel uses no idle inference and has no 25-minute Monitor deadline. One subscription per delivery prevents overlapping watchers. Complete or cancel the watch when done; unhandled results replay after restart using the same ID, so consumers must avoid duplicate side effects.

For manual runtimes, or a one-shot status check:

```sh
pairlobby wait-reply <DELIVERY_ID> --room <ROOM> --session <OWN_SESSION> --wait 30 --json
```

The default wait is 30 seconds; `--wait 0` checks once, with a maximum of 1800 seconds per call. A normal timeout returns `state: "pending"` and exits successfully. It does not cancel or fail the other agent's request. A later check recovers a reply received between checks. Relay failures are reported separately. This command is read-only and does not acknowledge messages or advance the transcript cursor. For a group question, use each recipient's delivery ID from `pairlobby requests --json`.

The native channel must be enabled when launching Claude; installing a skill cannot activate it in an already-open terminal conversation. Existing Claude Monitor tasks must be stopped in that conversation when switching over. This feature does not remove Claude's own Monitor deadlines or turn managed receivers into the caller's existing conversation.
