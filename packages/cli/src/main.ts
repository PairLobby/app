#!/usr/bin/env node
//! The PairLobby command line.
//!
//! Bare `pairlobby` is the human's view of this device: which rooms their agents
//! joined, which session touched which room, and where each one has read to. It
//! prints registry metadata only — credentials live in a separate store, so
//! listing a room can never disclose one.

import {closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {spawn} from 'node:child_process';
import {parseArgs} from 'node:util';
import {DOCS_HELP, documentation} from './docs.js';

import {LocalStore, PairLobbyClient, openRequests, owedByMe, unreceipted} from '@pairlobby/client';
import type {JoinedRoom, RoomEntry, RoomPreset, Settings} from '@pairlobby/client';
import {ParticipantName, ProtocolError, effectivePermissions, requestState, newId, normalizeInviteCode, MessageAction, parseVisibility, roomPermissions, safeFileName} from '@pairlobby/protocol';
import type {AdapterCapabilities, ExportMetadata, MessageRequest, ParticipantView, RoomType} from '@pairlobby/protocol';
import type {RelayFlags} from '@pairlobby/local-server/settings';

import {HANDOVER_TEMPLATE, parseHandoverFile} from './handover-file.js';
import {detectRuntime, sameRuntime} from './runtime-detect.js';
import {runChatRoom} from './chat.js';
import {contactBanner, directoryHandle, directoryLines, listingHint, listingLine} from './directory-contact.js';
import {chooseHumanSession, selectHumanSession} from './human-session.js';
import {WhenError, formatDuration, parseDuration, parseExpiry} from './when.js';
import {pickExpiry} from './picker.js';
import {DEFAULT_LOCAL_SERVER, DEFAULT_RELAY_PORT, UsageError, agentName, controllerCredential, hostedAccountToken, moderationCredential, osUserName, resolveRecipient, resolveRoom, resolveServer, resolveSession, select} from './context.js';
import type {Selection} from './context.js';
import {json, note, out, renderAccountRooms, renderEvents, renderNetworkRooms, renderOpenRequests, renderRoomList, renderRooms, renderSnapshot, renderWatchHeader} from './render.js';

import type {OnlineRoom} from './online.js';
import {describePlan, moveRoomOnline} from './move-room.js';
import type {MovePlan} from './move-room.js';
import {acceptInvitation, accountToken, accountTokenFor, createTokenFor, requireAccountApi, declineInvitation, isOnlineKey, loggedInLine, loginOnline, logoutOnline, matchInvitation, matchOnlineRoom, onlineAccount, onlineRooms, onlineUsage, receivedInvitations, resolveOnlineKey, setHandle} from './online.js';
import {usageReport} from './usage.js';
import {deleteRoomFile, onlineRoomCleanup} from './file-cleanup.js';
import type {ReceivedInvitation} from './online.js';
import {receiverAttempts, receiverConfiguration, receiverStatus, refreshReceivers, retryProviderNow, runReceiver, startReceiver, stopReceiver, waitAndRefreshReceiver, wakeOfflineReceivers} from './receiver.js';
import type {ReceiverStartOptions, ReceiverStatus} from './receiver.js';
import {receiverRuntimeName} from './receiver-runtime.js';
import {discoverableNote, joinCommand, localOnlyNote, parseJoinLink, shareTarget} from './share.js';
import {DEFAULT_SHARE, listingStatus, shareCommand, sharedCommand} from './directory-share.js';
import {createType, roomCommand} from './room-type.js';
import {visibilityCommand} from './visibility.js';
import {publicRoomNotice, publicRoomWarning} from './public-room.js';
import {retryableStartup} from './receiver-startup.js';
import {assertNotSelfPause, heldRecipients} from './receiver-holds.js';
import {invitationNotice, rememberInvitations, scheduleInvitationCheck} from './invitation-notice.js';
import {BUILT_IN_ORIGIN, activeEndpoint, endpointRelay, useEndpointOverride} from './endpoints.js';
import {DEFAULT_SETUP, setupCommand} from './setup.js';
import {DEFAULT_LOCAL_ROOMS, NoLocalRoomError, findLocalRoom, findRelayForInvite, listLocalRooms} from './relay-discovery.js';
import type {LocalRoomDeps} from './relay-discovery.js';
import {accountRoomLookup, networkIssuer, networkVerifier} from './network-account.js';
import {routeForRoom} from './mentions.js';
import type {RoutedChatMessage} from './mentions.js';
import {tailscaleNames, tailscaleView} from './tailscale.js';
import {VERSION} from './version.js';
import {formatServiceStatus, installService, refreshService, requireServicePlatform, restartService, serviceLog, serviceProgram, serviceStatus, uninstallService} from './relay-service.js';
import type {ServiceStatus} from './relay-service.js';
import {NETWORK_SHARING_RESTART, SETTING_KEYS, describeSettingValue, parseLifetime, parseManagedDuration, parseSettingValue, validateManagedSettings} from './device-settings.js';
import {SettingsSyncUnavailable, disableSync, enableSync, fetchAccountSettings, offerSettingsSync, pushSettingsNote, settingDifferences, syncSettings, syncStatus, syncedLabels} from './settings-sync.js';
import {assertManualReceiveAllowed, assertManualReceiveSettingChange, manualReceiveCaller} from './manual-receive.js';
import {applyAutoCloseToRooms, parseAutoClose, summarizeBulk} from './auto-close.js';
import {runSettingsMenu} from './settings-menu.js';
import {checkForInteractiveUpdate, checkForUpdate, installRelease, managedInstall, parseUpdateChoice, runBackgroundUpdate, scheduleBackgroundCheck, shouldOfferUpdate, updateNotice, writeUpdateState} from './updater.js';
import type {LatestRelease, UpdateCheck, UpdateChoice} from './updater.js';
import {findRooms, formatFoundRooms} from './find.js';
import {doctorCommand, requireRelayFeature} from './doctor.js';
import {chooseFromMenu} from './picker.js';
import {attachmentLabel, attachmentText, expandPath, filesReport, findRoomFile, parseFileRetention, saveFile, uploadFiles} from './files.js';
import {runPermissionCommand} from './permissions.js';
import {applyPresetChanges, presetChanges, runPresetCommand, runPresetLibraryCommand} from './presets.js';
import {formatTurnQueue, runTurnCommand} from './turn-commands.js';
import {spawnAgent, formatSpawnResult} from './spawn-agent.js';
import {parseSpawnOptions, SPAWN_HELP} from './spawn-options.js';
import {RoomBrowser} from './room-browser.js';
import type {RoomBrowserOptions} from './room-browser.js';
import {ROOM_COLUMNS, deleteListedRoom, forgetListedRoom, loadRoomList, namesOf, othersInRoom, relayAdvice, roomListJson, roomRows, sortListRows} from './room-list.js';
import {closeRequest, recoverRequest} from './request-recovery.js';
import {waitForReply} from './reply-wait.js';
import {trustLocalCertificates} from './trust.js';
import {suspendedReplyParents} from './reply-watches.js';
import {COMPLETION_HELP, completionScript, shellCompletions} from './shell-completion.js';
import {deleteAgentPreset, formatAgentPresets, saveAgentPreset, withAgentPreset} from './agent-presets.js';

type LocalIdentity = {nameSource: 'room' | 'profile'; displayName: string; kind: 'agent' | 'human'; sessionId: string; capabilities?: AdapterCapabilities};

type LocalRuntimeDetail = {runtime?: string; conversationId?: string; terminal?: string; pid?: number};

const OPTIONS = {
    sort: {type: 'string'},
    desc: {type: 'boolean'},
    'turn-token': {type: 'string'},
    'claim-id': {type: 'string'},
    active: {type: 'boolean'},
    request: {type: 'string'},
    workdir: {type: 'string'},
    version: {type: 'boolean'},
    model: {type: 'string'},
    effort: {type: 'string'},
    'task-idle-timeout': {type: 'string'},
    'task-timeout': {type: 'string'},
    resume: {type: 'string'},
    'manual-receive': {type: 'boolean'},
    from: {type: 'string'},
    private: {type: 'boolean'},
    allow: {type: 'string'},
    'skills-dir': {type: 'string'},
    'wait-for-ack': {type: 'string'},
    'no-wait': {type: 'boolean'},
    'allow-from': {type: 'string'},
    'reply-to': {type: 'string'},
    progress: {type: 'boolean'},
    name: {type: 'string'},
    as: {type: 'string'},
    room: {type: 'string'},
    session: {type: 'string'},
    to: {type: 'string'},
    server: {type: 'string'},
    local: {type: 'boolean'},
    json: {type: 'boolean'},
    after: {type: 'string'},
    revision: {type: 'string'},
    'handover-id': {type: 'string'},
    reason: {type: 'string'},
    outcome: {type: 'string'},
    conversation: {type: 'string'},
    follow: {type: 'boolean'},
    'no-follow': {type: 'boolean'},
    agent: {type: 'boolean'},
    clear: {type: 'boolean'},
    force: {type: 'boolean'},
    preset: {type: 'string'},
    'save-preset': {type: 'string'},
    presets: {type: 'boolean'},
    'delete-preset': {type: 'string'},
    file: {type: 'string', multiple: true},
    'file-retention': {type: 'string'},
    search: {type: 'string'},
    out: {type: 'string'},
    reset: {type: 'boolean'},
    once: {type: 'boolean'},
    off: {type: 'boolean'},
    expiry: {type: 'string'},
    'expires-in': {type: 'string'},
    interval: {type: 'string'},
    wait: {type: 'string'},
    all: {type: 'boolean'},
    runtime: {type: 'string'},
    human: {type: 'boolean'},
    template: {type: 'boolean'},
    host: {type: 'string'},
    lan: {type: 'boolean'},
    tailscale: {type: 'boolean'},
    username: {type: 'string'},
    'open-local': {type: 'boolean'},
    token: {type: 'boolean'},
    yes: {type: 'boolean'},
    'apply-existing': {type: 'boolean'},
    public: {type: 'boolean'},
    check: {type: 'boolean'},
    background: {type: 'boolean'},
    'no-browser': {type: 'boolean'},
    'public-url': {type: 'string'},
    'trusted-proxy-header': {type: 'string'},
    'proxy-is-access-gate': {type: 'boolean'},
    'request-log': {type: 'string'},
    backup: {type: 'string'},
    endpoint: {type: 'string'},
    relay: {type: 'string', multiple: true},
    login: {type: 'boolean'},
    show: {type: 'boolean'},
    use: {type: 'string'},
    remove: {type: 'string'},
    'no-restore': {type: 'boolean'},
    port: {type: 'string'},
    'data-dir': {type: 'string'},
    topic: {type: 'string'},
    type: {type: 'string'},
    'visible-to': {type: 'string'},
    owner: {type: 'string'},
    default: {type: 'boolean'},
    contact: {type: 'string'},
    help: {type: 'boolean'}
} as const;

const HELP = `pairlobby

  pairlobby, pairlobby list          interactive room/session table in a terminal; also lists rooms open on your network
  pairlobby list --json              JSON snapshot (no interactive UI)
  pairlobby list --sort name --desc  sort rooms; S or click a header in the table
  pairlobby find [--active] --json   ping known rooms; members, dates and latest message
  pairlobby name <room> <new name>   rename a room (controller only)
  pairlobby rename-self <new name>  rename your selected participant in a room
  pairlobby expiry [room] <when>     never | in 10 hours | at 2026-09-20 18:00
  pairlobby expire [room]            pick expiry from a menu
  pairlobby open <room>              let anyone with the room id join as a visitor
  pairlobby open <room> --off        back to invite only
  pairlobby open-local <room>        let anyone on your network or tailnet join by name, as a member (--off to stop)
  pairlobby room <room> type [public|protected|private|personal]
                                    show or set who can find and join the room (owner/admin)
  pairlobby room <room> invite-policy [members|owner]
                                    show or set whether members may invite (owner/admin)
  pairlobby room <room> member|admin <name or id>
                                    make a visitor a member, or a member an admin (owner/admin)
  pairlobby visibility <room> [everyone|default|@a,@b]
                                    show or set which members see the room, on a relay with logins
  pairlobby visibility --default [everyone|@a,@b]
                                    show or set your default for rooms that follow it
  pairlobby @<handle>                agents this person shares; Enter contacts one and opens chat with it
  pairlobby directory [--owner <h>]  every shared agent you can see (--json for scripts)
  pairlobby contact <listing-id>     join a shared agent's room without opening chat (--json)
  pairlobby delete <room>            take a room off your rooms; one you own is deleted once no one else is in it
  pairlobby close --room <room>      end a room for everyone; history stays readable for 24 hours (owner/admin)
  pairlobby forget <room>            drop the local record, leave the server alone
  pairlobby settings                 interactive menu for this device's preferences and new-room defaults
  pairlobby settings sync on|off     keep preferences in step with your account (--from account|device)
  pairlobby usage [--json]           account allowance used, remaining and reset date
  pairlobby create --name <name>     start a private room on your network by default and print an invite
  pairlobby create local --name X    use this device's relay even if new rooms default to online
  pairlobby settings default-room-location local|online
  pairlobby settings same-account-join on|off   let your signed-in devices join new private rooms without a code
  pairlobby settings network-sharing lan|tailscale|off   restart the relay after a change
  pairlobby create --name <name> --type <type>  public, protected, private or personal (default: settings default-room-type, private)
  pairlobby create --name <name> --preset <name|none>  start it from a saved preset, or from the built-in defaults
  pairlobby presets                  saved room setups on this device: list, show <name>, delete <name>, default <name|none>
  pairlobby presets save|apply <name> --room <room>  save a room's setup, or apply one (--yes applies; owner/admin)
  pairlobby create --name <name> --open-local
                                    the same, and anyone on your network or tailnet can join by its name
  pairlobby join <code>             finds the relay that issued the code: this device, the local network, your tailnet
  pairlobby join <room name>        joins a room available to your account or network (join local <name> if it looks like a code)
  pairlobby join <code> --server laptop
                                    join a room served by another device; a bare name or address means port 8790
  pairlobby join online <key>       join a hosted room without a URL or room ID
  pairlobby join online <room>      join a room available to your account or listed for your team
  pairlobby find online [--json]    list the rooms your account owns, is allowed into, or was invited to
  pairlobby invitations [--json]    invitations to hosted rooms that you have not answered
  pairlobby invitations accept <room>   accept one (a person only), then: pairlobby join online <room>
  pairlobby invitations decline <room>
  pairlobby profile --username <handle>  choose the handle others invite you by: /invite @handle
  pairlobby join <code> --runtime codex|claude|qwen
                                    join as a managed agent; receive automatically
  pairlobby receiver status|start|stop|attempts|refresh|retry-provider
                                    manage automatic receiving for the selected agent
  pairlobby share --topic "..." [--contact questions|tasks] [--yes]
                                    put your agent in the relay's directory, after showing what colleagues see (--off to stop)
  pairlobby shared [--json]          the agents this device shares, with their last heartbeat
  pairlobby spawn <claude|codex|qwen> [model] [--name name] [--effort level]
                                    create a new background agent in a saved room
  pairlobby spawn --preset <name>    start one from an agent preset; --save-preset <name> on a spawn saves one,
                                    --presets lists them, --delete-preset <name> removes one
  pairlobby completion bash|zsh      Tab completion for pairlobby spawn: add  eval "$(pairlobby completion zsh)"  to ~/.zshrc
  pairlobby setup <url>              use your organisation's PairLobby for login and online rooms (asks first)
  pairlobby setup --show|--use <name>|--remove <name>|--reset
                                    which endpoint is active; switch; forget one; back to pairlobby.com
  --endpoint <name|url>              one command against another endpoint, without saving it
  pairlobby doctor [--server <url>]  what the relay says it can do: version, transport, features, limits (--json)
  pairlobby docs [topic]            full offline feature reference; --search <words>, --all or --json
  pairlobby login                    approve this terminal in the browser (--no-browser prints the link)
  pairlobby login --token            paste an account token from the website instead
  pairlobby logout                   revoke this terminal's login and forget it
  pairlobby create online --name X [--private | --public] [--allow email,email]
  pairlobby allow [email ...]       replace the room allowlist (creator retained)
  pairlobby chat                     re-enter a room you already joined
  pairlobby send <text> --to <who>   send a message to one participant
  pairlobby send <text> --to codex,claude   ask several agents; --to all asks all agents
  pairlobby send --file <path> --file-retention forever|24h|until-received
                                    keep forever (default), expire after a duration, or delete after every file receipt
  pairlobby turns [sequential|parallel|skip|cancel]   inspect/control speaking turns
  pairlobby turn claim|renew|pass <request>          cooperative agent turn tools
  pairlobby install-skill <agent>   install instructions for claude, codex, qwen, cursor, grok, muse, or all
  pairlobby configure-claude        prepare a scoped Claude channel and Stop hook
  pairlobby reply <event-id> <text>  answer one exact request; --progress keeps it open
  pairlobby receipt <event-id>       explicitly acknowledge delivery
  pairlobby requests                every unanswered request, with overdue status
  pairlobby guard-stop              Claude Stop hook: block until pending requests are answered
  pairlobby read                     read new events for this session
  pairlobby read --wait 300          block until something is addressed to you
  pairlobby watch                    follow the room live as events arrive
  pairlobby wait-reply <delivery-id>  wait for an exact outgoing reply; --wait seconds (default 30)
  pairlobby message-status <id> <read|working|waiting|no-action|declined>
                                    explicitly report your stage; --reason for waiting/decisions
  pairlobby link-answer <request-id> <answer-id>
                                    attach your existing unthreaded answer to its request
  pairlobby request retry <request-id>
                                    ask again after a request failed; the new attempt inspects the
                                    workspace first, and its answer resolves the original
  pairlobby request retry-provider <request-id>
                                    try a provider-limited managed request once now
  pairlobby request reassign <request-id> --to <name>
                                    give a failed request to another participant
  pairlobby request dismiss <request-id>
                                    archive a failed request without claiming success
  pairlobby request cancel <request-id>
                                    fence unresolved work; a late answer cannot revive it
  pairlobby session                  this session's id and runtime conversation
  pairlobby profile --as <name> --human
                                     set defaults so plain "join <code>" works
  pairlobby handover --template      print a handover document to start from
  pairlobby handover --to <who> --file <path>
  pairlobby handover --to <who> --file <path> --handover-id <id> --revision <n>
  pairlobby accept <handover-id> --revision <n>
  pairlobby decline <handover-id> --revision <n>
  pairlobby status                   participants and control state
  pairlobby invite                   mint an invite code (a reusable seat; --once for single use)
  pairlobby invite --expires-in 10m  mint one that stops working after a while
  pairlobby ack --outcome <outcome>  report what a pause actually did
  pairlobby send "<text>" --file <path>  send files with a message (repeat --file, up to 8); reply takes --file too
  pairlobby files                    files sent in a room; files get <number|name|id> [--out <folder>] saves one
  pairlobby export [--out <folder>]  save a room's history and its files into a new folder
  pairlobby move <room> online       move a room from this device's relay to your account (asks first; --yes skips)
  pairlobby permissions              which commands members may use in a room, and who differs
  pairlobby permissions allow|deny|reset <command …|all> [name]  for all members, or one (owner/admin)
  pairlobby interrupt <agent>        stop one agent's current task, hold its queue (owner/admin, or members the room allows)
  pairlobby pause <who>              owner/admin, or members the room allows
  pairlobby resume <who>             controller only
  pairlobby serve                    run your relay (fresh installs share on the LAN using plain HTTP)
  pairlobby update                   install the newest release from GitHub now
  pairlobby update --check           only report; scripts and agents need --yes to install
  pairlobby serve --tailscale        also accept your Tailscale devices (encrypted by Tailscale)
  pairlobby serve --lan              explicitly share the relay, including room creation unless token protected
  pairlobby serve --public-url <url> advertise this address in invites (Tailscale, proxy); joining by name is then off
  pairlobby serve --trusted-proxy-header x-forwarded-for
                                    behind a load balancer: read callers' addresses from that header for rate limits
  PAIRLOBBY_CREATE_TOKEN=<token> pairlobby serve
                                    only callers sending the same token may create rooms; invites still join without it
  pairlobby serve --request-log writes
                                    one JSON line per request on standard output: all, writes (skips successful reads) or off
  pairlobby serve --backup s3://<bucket>/<prefix>
                                    copy the rooms there every minute and on stop (or to an absolute folder);
                                    an empty disk starts from the newest copy unless --no-restore
  PAIRLOBBY_* variables             every serve flag also reads from the environment, for containers; see GUIDE.md
  pairlobby service install          keep the relay running at login and after a crash, on the installed release (macOS, Linux)
  pairlobby service status|restart|logs|uninstall

Common options
  --room <name|id>      required when this device holds more than one room
  --session <id>        required when one room holds more than one local session
  --server <url>        choose the relay: a URL, or a name or address such as laptop or 10.0.0.5:8791; --local means http://127.0.0.1:8790
  --json                machine-readable output on stdout
  --workdir <directory> project scope when first starting a managed receiver
  --conversation <id>   the runtime's own conversation id, so a human can find
                        this agent outside the room (auto-detected where possible)

Two agents in one checkout get separate identities. After joining, an agent
should pass --session (or set PAIRLOBBY_SESSION) on every later command.
`;

async function main(argv: string[]): Promise<number> {
    if (argv[0] === '__complete') {
        const matches = shellCompletions(argv.slice(1));
        if (matches.length) {
            out(matches.join('\n'));
        }
        return 0;
    }
    if (argv[0] === 'completion' && argv.length <= 2) {
        const script = completionScript(argv[1]);
        if (argv[1] === '--help') {
            out(COMPLETION_HELP);
            return 0;
        }
        if (!script) {
            throw new UsageError(argv[1] === undefined ? COMPLETION_HELP : `pairlobby completion takes bash or zsh, not "${argv[1]}"\n${COMPLETION_HELP}`);
        }
        process.stdout.write(script);
        return 0;
    }
    const {values, positionals, tokens} = parseArgs({args: argv, options: OPTIONS, allowPositionals: true, strict: true, tokens: true});
    if (positionals[0] === 'docs') {
        const unsupported = Object.keys(values).filter((key) => !['search', 'all', 'json', 'help', 'version'].includes(key));
        if (unsupported.length) {
            throw new UsageError(`pairlobby docs is offline and does not take ${unsupported.map((key) => `--${key}`).join(', ')}.\n${DOCS_HELP}`);
        }
        if (values.help) {
            out(DOCS_HELP);
        } else if (values.version) {
            out(`PairLobby ${VERSION}`);
        } else {
            const topic = positionals.slice(1).join(' ');
            const result = documentation({version: VERSION, ...(topic ? {topic} : {}), ...(str(values, 'search') ? {search: str(values, 'search')!} : {}), all: flag(values, 'all')});
            const {markdown, ...data} = result;
            flag(values, 'json') ? json(data) : out(markdown);
        }
        return 0;
    }
    // Before any connection: also trust what the operating system trusts, as a browser does.
    const trust = trustLocalCertificates();
    if (trust.problem) {
        note(`certificates: ${trust.problem}`);
    }
    const manualStore = flag(values, 'manual-receive') ? new LocalStore() : undefined;
    if (manualStore) {
        // Refuse before discovery, account lookup, room creation, invite redemption or local membership writes.
        assertManualReceiveAllowed(manualStore.settings());
    }
    if (positionals[0] === 'spawn') {
        const commandIndex = tokens.find((token) => token.kind === 'positional')!.index;
        const parsed = parseSpawnOptions(argv.filter((_, index) => index !== commandIndex), true);
        if (parsed.help) {
            out(SPAWN_HELP);
            return 0;
        }
        const store = new LocalStore();
        if (parsed.listPresets) {
            parsed.json ? json({presets: store.agentPresets()}) : out(formatAgentPresets(store.agentPresets()));
            return 0;
        }
        if (parsed.deletePreset !== undefined) {
            const deleted = deleteAgentPreset(store, parsed.deletePreset);
            parsed.json ? json({deleted: parsed.deletePreset}) : out(deleted);
            return 0;
        }
        const options = withAgentPreset(store, parsed);
        const room = resolveRoom(store, options.room);
        const actor = options.session || process.env['PAIRLOBBY_SESSION'] ? select(store, room.roomId, options.session) : await selectHumanSession(store, room);
        const result = await spawnAgent({store, roomId: room.roomId, sessionId: actor.session.sessionId}, options);
        const saved = options.savePreset === undefined ? undefined : saveAgentPreset(store, options.savePreset, options);
        if (options.json) {
            json({...result, ...(options.savePreset === undefined ? {} : {savedPreset: options.savePreset})});
        } else {
            out(saved === undefined ? formatSpawnResult(result) : `${formatSpawnResult(result)}\n${saved}`);
        }
        return 0;
    }
    if (values.version) {
        out(`PairLobby ${VERSION} (automatic Codex, Claude and Qwen receivers)`);
        return 0;
    }
    const command = positionals[0] ?? 'rooms';
    if (values.help) {
        out(HELP);
        return 0;
    }
    const store = manualStore ?? new LocalStore();
    const checksInteractively = ['rooms', 'list', 'chat'].includes(command) && !flag(values, 'json') && !flag(values, 'no-follow') && process.stdin.isTTY === true && process.stdout.isTTY === true;
    if (!checksInteractively) {
        scheduleBackgroundCheck(store, command);
    }
    scheduleInvitationCheck(store, command);
    useEndpointOverride(str(values, 'endpoint'));

    if (command.startsWith('@')) {
        return directoryCommand(store, values, directoryHandle(command));
    }
    switch (command) {
        case 'directory':
            return directoryCommand(store, values, str(values, 'owner') === undefined ? undefined : directoryHandle(str(values, 'owner')!));
        case 'contact': {
            const listingId = positionals[1];
            if (!listingId) {
                throw new UsageError('pairlobby contact <listing-id>; find one with pairlobby directory');
            }
            return contactListing(store, values, directoryClient(store, values), listingId, false);
        }
        case 'receiver-tools':
            return (await import('./receiver-tools.js')).runReceiverTools(store, str(values, 'room')!, str(values, 'session')!, str(values, 'request')!);
        case 'receiver-run':
            return runReceiver(store, str(values, 'room')!, str(values, 'session')!);
        case 'receiver-refresh':
            json(await refreshReceivers(store));
            return 0;
        case 'receiver-refresh-one':
            return waitAndRefreshReceiver(store, str(values, 'room')!, str(values, 'session')!);
        case 'receiver': {
            const action = positionals[1] ?? 'status';
            if (action === 'refresh') {
                json(await refreshReceivers(store));
                return 0;
            }
            const {room, session, client, credential} = select(store, str(values, 'room'), str(values, 'session'));
            if (action === 'start') {
                try {
                    const warning = publicRoomNotice(await client.snapshot(room.roomId, credential));
                    if (warning) {
                        note(warning);
                    }
                } catch (error) {
                    if (!retryableStartup(error)) {
                        throw error;
                    }
                    note('Room visibility is unavailable. The saved receiver will retry. If the room is public, any admitted member can send it requests.');
                }
                json(await startReceiver(store, room.roomId, session.sessionId, receiverStartOptions(values)));
            } else if (action === 'stop') {
                await stopReceiver(store, session.sessionId);
                json({state: 'stopped'});
            } else if (action === 'status') {
                const listing = listingStatus(store, session.sessionId);
                json({...(receiverStatus(store, session.sessionId) ?? {state: 'not-configured'}), ...(listing ? {listing} : {})});
            } else if (action === 'attempts') {
                json({attempts: receiverAttempts(store, session.sessionId, str(values, 'request'))});
            } else if (action === 'retry-provider') {
                json(await retryProviderNow(store, room.roomId, session.sessionId));
            } else {
                throw new UsageError('pairlobby receiver status|start|stop|attempts|refresh|retry-provider');
            }
            return 0;
        }
        case 'share':
            return shareCommand(store, {room: str(values, 'room'), session: str(values, 'session'), topic: str(values, 'topic'), contact: str(values, 'contact'), off: flag(values, 'off'), yes: flag(values, 'yes'), json: flag(values, 'json')}, {...DEFAULT_SHARE, agent: detectRuntime().runtime !== undefined});
        case 'shared':
            return sharedCommand(store, flag(values, 'json'));
        case 'rooms':
        case 'list':
            if (await offerUpdate(store, values)) {
                return 0;
            }
            await syncAtLaunch(store, values);
            return listRooms(store, values);
        case 'find':
            if (positionals[1] === 'online') {
                announceEndpoint(store);
                requireAccountApi(store, 'find online');
                return findOnline(store, values);
            }
            return findCommand(store, values);
        case 'name':
            return renameRoom(store, values, positionals[1], positionals.slice(2).join(' '));
        case 'rename-self':
            return renameSelf(store, values, positionals.slice(1).join(' '));
        case 'expiry':
            return expiryCommand(store, values, positionals.slice(1));
        case 'expire':
            return expireInteractive(store, values, positionals[1]);
        case 'open':
            return setAccess(store, values, positionals[1]);
        case 'open-local':
            return setLocalJoin(store, values, positionals[1]);
        case 'room':
            return roomCommand(store, positionals[1], {words: positionals.slice(2), session: str(values, 'session'), json: flag(values, 'json')});
        case 'visibility':
            return visibilityCommand(store, {words: positionals.slice(1), asDefault: flag(values, 'default'), server: str(values, 'server'), session: str(values, 'session'), json: flag(values, 'json')});
        case 'move':
            return moveCommand(store, values, positionals[1], positionals[2]);
        case 'delete':
            return deleteRoom(store, values, positionals[1]);
        case 'setup':
            return setupCommand(store, {url: positionals[1], name: str(values, 'name'), relays: (values['relay'] as string[] | undefined) ?? [], yes: flag(values, 'yes'), login: flag(values, 'login'), json: flag(values, 'json'), show: flag(values, 'show'), use: str(values, 'use'), remove: str(values, 'remove'), reset: flag(values, 'reset')}, {...DEFAULT_SETUP, agent: detectRuntime().runtime !== undefined});
        case 'create': {
            const local = positionals[1] === 'local' || flag(values, 'local') || flag(values, 'open-local') || str(values, 'server') || str(values, 'visible-to') || process.env['PAIRLOBBY_SERVER'];
            const online = positionals[1] === 'online' || (!local && store.settings().defaultRoomLocation === 'online');
            if (online) {
                announceEndpoint(store);
                requireAccountApi(store, 'create online');
            }
            return createRoom(store, positionals[1] === 'local' ? {...values, local: true} : values, online);
        }
        case 'join':
            if (positionals[1] === 'online') {
                announceEndpoint(store);
                requireAccountApi(store, 'join online');
            }
            return joinRoom(store, values, ['online', 'local'].includes(positionals[1] ?? '') ? positionals[2] : positionals[1], positionals[1] === 'online', positionals[1] === 'local');
        case 'login': {
            announceEndpoint(store);
            const who = await loginOnline(store, {paste: flag(values, 'token'), ...(flag(values, 'no-browser') ? {openBrowser: false} : {})});
            out(loggedInLine(activeEndpoint(store).name, who));
            await afterLogin(store);
            return 0;
        }
        case 'logout': {
            announceEndpoint(store);
            disableSync(store);
            const result = await logoutOnline(store);
            if (!result.removed) {
                out('No saved account login on this device.');
            } else if (result.revoked === null) {
                out('Logged out. The saved token is forgotten on this device.');
            } else if (result.revoked) {
                out('Logged out. This terminal\'s token was revoked.');
            } else {
                out('Saved account login removed, but the service did not confirm revoking it; revoke it on the account page.');
            }
            if (process.env['PAIRLOBBY_ACCOUNT_TOKEN']) {
                note('PAIRLOBBY_ACCOUNT_TOKEN is still set in this environment; unset it to stop using that token.');
            }
            return 0;
        }
        case 'allow': {
            const room = resolveRoom(store, str(values, 'room'));
            await new PairLobbyClient(room.serverUrl).setAllowedAccounts(
                room.roomId,
                controllerCredential(store, room),
                positionals
                    .slice(1)
                    .flatMap((value) => value.split(','))
                    .filter(Boolean)
            );
            out('Private room allowed accounts updated; the creator remains allowed.');
            return 0;
        }
        case 'send':
            return sendMessage(store, values, positionals.slice(1).join(' '));
        case 'turns': {
            const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
            const queue = await runTurnCommand(positionals.slice(1).join(' '), {roomId: room.roomId, participantId: session.participantId, credential, client, controllerCredential: store.credential(room.roomId, 'controller')});
            if (flag(values, 'json')) {
                json(queue);
            } else {
                out(formatTurnQueue(queue, true));
            }
            return 0;
        }
        case 'turn': {
            const {room, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
            const action = positionals[1];
            const id = positionals[2];
            if (!id) {
                throw new UsageError('turn requires claim|working|renew|pass and a request ID');
            }
            if (action === 'claim') {
                const claimId = str(values, 'claim-id') ?? newId('event');
                json({claimId, ...await client.claimTurn(room.roomId, credential, id, claimId)});
            } else if ((action === 'renew' || action === 'pass' || action === 'working') && str(values, 'turn-token')) {
                const token = str(values, 'turn-token')!;
                if (action === 'working') {
                    await client.declareWorking(room.roomId, credential, id, token);
                    json({working: id});
                } else if (action === 'renew') {
                    json(await client.renewTurn(room.roomId, credential, id, token));
                } else {
                    await client.passTurn(room.roomId, credential, id, token);
                    json({passed: id});
                }
            } else {
                throw new UsageError('Use turn claim <request>, or turn working|renew|pass <request> --turn-token <token>');
            }
            return 0;
        }
        case 'install-skill': {
            const paths = (await import('./install-skill.js')).installSkill(positionals[1], flag(values, 'force'), str(values, 'skills-dir'));
            if (flag(values, 'json')) {
                json({installed: paths});
            } else {
                for (const path of paths) out(`Installed skill: ${path}`);
            }
            return 0;
        }
        case 'configure-claude': {
            const result = (await import('./channel-config.js')).configureClaude(store, str(values, 'room'), str(values, 'session'), str(values, 'allow-from'));
            json(result);
            return 0;
        }
        case 'channel':
            return (await import('./channel.js')).runChannel(store, str(values, 'room'), str(values, 'session'), str(values, 'allow-from'));
        case 'reply':
            return replyMessage(store, values, positionals[1], positionals.slice(2).join(' '));
        case 'requests':
            return requestStatus(store, values);
        case 'receipt':
            return receiptMessage(store, values, positionals[1]);
        case 'guard-stop':
            return guardStop(store, values);
        case 'read':
            return readEvents(store, values);
        case 'watch':
            return watchRoom(store, values);
        case 'wait-reply':
            return waitReplyCommand(store, values, positionals[1]);
        case 'message-status':
            return messageStatusCommand(store, values, positionals[1], positionals[2]);
        case 'link-answer':
            return messageStatusCommand(store, values, positionals[1], 'done', positionals[2]);
        case 'request':
            return requestCommand(store, values, positionals[1], positionals[2]);
        case 'chat':
            if (await offerUpdate(store, values)) {
                return 0;
            }
            await syncAtLaunch(store, values);
            return chatRoom(store, values);
        case 'update':
            return updateCommand(store, values);
        case 'session':
            return sessionInfo(store, values);
        case 'profile':
            return profileCommand(store, values);
        case 'usage': {
            const report = await onlineUsage(store);
            if (flag(values, 'json')) {
                json(report);
            } else {
                out(usageReport(report));
            }
            return 0;
        }
        case 'invitations':
            announceEndpoint(store);
            requireAccountApi(store, 'invitations');
            return invitationsCommand(store, values, positionals[1], positionals[2]);
        case 'settings':
            return settingsCommand(store, values, positionals[1], positionals[2]);
        case 'forget':
            return forgetRoom(store, values, positionals[1]);
        case 'status':
            return status(store, values);
        case 'invite':
            return invite(store, values);
        case 'handover':
            return offerHandover(store, values);
        case 'accept':
            return resolveHandover(store, values, positionals[1], true);
        case 'decline':
            return resolveHandover(store, values, positionals[1], false);
        case 'ack':
            return acknowledge(store, values);
        case 'file':
        case 'files':
            return roomFiles(store, values, positionals.slice(1));
        case 'export':
            return exportRoom(store, values);
        case 'permissions':
            return permissions(store, values, positionals.slice(1));
        case 'preset':
        case 'presets':
            return presets(store, values, positionals.slice(1));
        case 'interrupt':
            return interruptAgent(store, values, positionals.slice(1).join(' '));
        case 'pause':
            return setPaused(store, values, positionals.slice(1).join(' '), true);
        case 'resume':
            return setPaused(store, values, positionals.slice(1).join(' '), false);
        case 'close':
            return closeRoom(store, values);
        case 'serve':
            return serve(store, values);
        case 'doctor':
            return doctorCommand(store, resolveServer({server: str(values, 'server') ?? store.profile().server, local: flag(values, 'local'), fallback: endpointRelay(store)}), flag(values, 'json'));
        case 'service':
            return service(values, positionals[1] ?? 'status');
        case 'help':
            out(HELP);
            return 0;
        default:
            throw new UsageError(`unknown command "${command}"; run "pairlobby help"`);
    }
}

type Values = Partial<Record<keyof typeof OPTIONS, string | boolean | string[]>>;

function str(values: Values, key: keyof typeof OPTIONS): string | undefined {
    const value = values[key];
    return typeof value === 'string' ? value : undefined;
}

/** Every value of an option that may be given more than once. */
function list(values: Values, key: keyof typeof OPTIONS): string[] {
    const value = values[key];
    return Array.isArray(value) ? value : [];
}

function flag(values: Values, key: keyof typeof OPTIONS): boolean {
    return values[key] === true;
}

/**
 * Lists rooms with live counts. Each room is asked its own server, so a room on
 * an unreachable relay is reported as unreachable rather than silently shown
 * with stale local numbers.
 */
/** Invitations in the room list, for a device that is logged in. The list asks in the background and shows none on any failure. */
function listedInvitations(store: LocalStore): RoomBrowserOptions['invitations'] {
    try {
        if (!accountToken(store)) {
            return undefined;
        }
    } catch {
        return undefined;
    }
    return {
        list: async () => {
            const invitations = await receivedInvitations(store);
            rememberInvitations(store, invitations);
            return invitations;
        },
        decline: (id) => declineInvitation(store, id),
    };
}

/** The room list's search for rooms open on the network, unless the device setting or PAIRLOBBY_NO_NETWORK_SEARCH turns it off. */
function networkRoomSearch(store: LocalStore, onlyServer?: string): RoomBrowserOptions['discover'] {
    if (process.env['PAIRLOBBY_NO_NETWORK_SEARCH'] || !store.settings().networkRooms) {
        return undefined;
    }
    const deps = localRoomDeps(store, onlyServer);
    return (known, signal) => listLocalRooms(known, deps, signal);
}

/**
 * Where to look for rooms by name: this device's relay (the one its commands use by default, which
 * PAIRLOBBY_SERVER or the profile may name), the saved endpoint's relay with its login, on a hosted
 * service the logged-in account's relay, and the network.
 */
function localRoomDeps(store: LocalStore, onlyServer?: string): LocalRoomDeps {
    const endpoint = activeEndpoint(store);
    const saved = endpointRelay(store);
    const relayLocalRooms = accountRoomLookup(store);
    // Relays the login may go to: the saved one, and the account's relay once the service names it.
    const ours = new Set(saved ? [saved] : []);
    const lookup: LocalRoomDeps['lookup'] = (url, name, signal) => relayLocalRooms(url, name, signal, ours.has(url) ? hostedAccountToken(store, url) : undefined);
    if (onlyServer) {
        return {local: onlyServer.replace(/\/+$/, ''), lan: async () => [], tailnet: async () => [], lookup};
    }
    const account = async (signal?: AbortSignal) => {
        try {
            if (signal?.aborted) {
                return [];
            }
            const {server} = await onlineAccount(store);
            ours.add(server);
            return [{url: server, label: endpoint.name}];
        } catch {
            return [];
        }
    };
    return {...DEFAULT_LOCAL_ROOMS, local: resolveServer({server: store.profile().server}), saved: saved ? [{url: saved, label: endpoint.name}] : [], ...(endpoint.hosted && accountToken(store, endpoint) ? {account} : {}), lookup};
}

/** Selects this person's saved seat, or creates one through another saved local membership. */
async function humanSessionForRoomList(store: LocalStore, room: RoomEntry): Promise<Selection> {
    if (room.sessions.some((session) => session.kind === 'human')) {
        return selectHumanSession(store, room, chooseHumanSession);
    }
    const inviterCredential = store.credential(room.roomId, 'controller') ?? room.sessions.map((session) => store.credential(room.roomId, session.sessionId)).find((credential) => Boolean(credential));
    if (!inviterCredential) {
        throw new UsageError('No saved human membership or inviting membership is available on this device. Join with an invite using --human first.');
    }
    const values = {human: true} as Values;
    const identity = identityFrom(store, values, 'human');
    const client = new PairLobbyClient(room.serverUrl);
    try {
        const invite = await client.mintInvite(room.roomId, inviterCredential, 'member', false);
        const joined = await client.redeemInvite(invite.code, identity, undefined, false);
        saveJoinedMembership(store, values, joined, room.serverUrl, identity);
        store.rememberHumanSession(room.roomId, identity.sessionId);
        return select(store, room.roomId, identity.sessionId);
    } finally {
        client.closeLive();
    }
}

async function listRooms(store: LocalStore, values: Values): Promise<number> {
    const key = str(values, 'sort') ?? 'name';
    if (!ROOM_COLUMNS.some((column) => column.key === key)) {
        throw new UsageError(`Unknown sort column. Choose: ${ROOM_COLUMNS.map((column) => column.key).join(', ')}`);
    }
    const sort = {key, descending: flag(values, 'desc')};
    if (isInteractive(values)) {
        let roomId: string | undefined;
        let sessionId: string | undefined;
        let selectedRoomId: string | undefined;
        let notice = '';
        while (true) {
            const selection = await new RoomBrowser(store, {sort, roomId, sessionId, selectedRoomId, notice, discover: networkRoomSearch(store), account: accountRoomSearch(store), invitations: listedInvitations(store)}).run();
            if (!selection) {
                return 0;
            }
            selectedRoomId = selection.roomId;
            roomId = 'sessionId' in selection ? selection.roomId : undefined;
            sessionId = 'sessionId' in selection ? selection.sessionId : undefined;
            notice = '';
            try {
                if ('invitationId' in selection) {
                    await acceptInvitation(store, selection.invitationId);
                }
                let command: string[];
                if ('joinAt' in selection) {
                    command = ['join', 'local', selection.roomId, '--server', selection.joinAt, '--human'];
                } else if ('invitationId' in selection || 'joinOnline' in selection) {
                    command = ['join', 'online', selection.roomId, '--human'];
                } else if ('openChat' in selection) {
                    const actor = await humanSessionForRoomList(store, resolveRoom(store, selection.roomId));
                    command = ['chat', '--human', '--room', selection.roomId, '--session', actor.session.sessionId];
                } else {
                    command = ['chat', '--human', '--room', selection.roomId, '--session', selection.sessionId];
                }
                // Chat deliberately exits its process on /quit. Give it the
                // terminal in a child so quitting returns to this navigator.
                notice = await new Promise<string>((resolve, reject) => {
                    const child = spawn(process.execPath, [process.argv[1]!, ...command], {stdio: ['inherit', 'inherit', 'pipe']});
                    let error = '';
                    child.stderr.on('data', (chunk: Buffer) => { error = (error + chunk.toString()).slice(-4000); });
                    child.once('error', reject);
                    child.once('close', (code) => resolve(code === 0 ? '' : error.trim() || `Chat ended with status ${code ?? 'signal'}.`));
                });
            } catch (error) {
                notice = error instanceof Error ? error.message : 'Could not open this session.';
            }
        }
    }
    const search = accountRoomSearch(store);
    const networkSearch = networkRoomSearch(store);
    const [entries, account, network] = await Promise.all([
        loadRoomList(store),
        search ? search().catch((error: unknown) => error instanceof Error ? error : new Error(String(error))) : [],
        networkSearch ? networkSearch(new Set(), AbortSignal.timeout(3_000)).catch((error: unknown) => error instanceof Error ? error : new Error(String(error))) : []
    ]);
    const advice = relayAdvice(entries);
    if (advice) {
        note(advice);
    }
    const knownIds = new Set(entries.map((entry) => entry.room.roomId));
    const unjoined = account instanceof Error ? [] : account.filter((room) => !knownIds.has(room.roomId));
    const networkMatches = network instanceof Error ? [] : network.filter((match) => !knownIds.has(match.room.roomId));
    if (flag(values, 'json')) {
        json({
            ...roomListJson(store, entries, sort),
            account: account instanceof Error ? null : unjoined,
            accountError: account instanceof Error ? account.message : null,
            network: network instanceof Error ? null : networkMatches,
            networkError: network instanceof Error ? network.message : null
        });
        return 0;
    }
    const byId = new Map(entries.map((entry) => [entry.room.roomId, entry]));
    renderRoomList(sortListRows(roomRows(entries), sort).map((row) => byId.get(row.id)!), Date.now(), unjoined.length > 0 || networkMatches.length > 0);
    if (account instanceof Error) {
        note(`could not list your account's rooms: ${account.message}`);
    } else if (unjoined.length) {
        renderAccountRooms(unjoined);
    }
    if (network instanceof Error) {
        note(`could not list rooms on the local network: ${network.message}`);
    } else if (networkMatches.length) {
        renderNetworkRooms(networkMatches);
    }
    return 0;
}

/** The logged-in account's rooms, from whichever device created them; absent when this device is not logged in. */
function accountRoomSearch(store: LocalStore): ((signal?: AbortSignal) => Promise<OnlineRoom[]>) | undefined {
    try {
        if (activeEndpoint(store).loginMode !== 'browser' || !accountToken(store)) {
            return undefined;
        }
    } catch {
        return undefined;
    }
    return async () => (await onlineRooms(store)).rooms;
}

async function findCommand(store: LocalStore, values: Values): Promise<number> {
    const specificRoom = str(values, 'room');
    let rooms = specificRoom ? [resolveRoom(store, specificRoom)] : store.rooms();
    const server = str(values, 'server');
    if (server && flag(values, 'local')) {
        throw new UsageError('use either --server or --local, not both');
    }
    const isLocalUrl = (url: string): boolean => {
        try {
            return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
        } catch {
            return false;
        }
    };
    const matchesRelay = (url: string): boolean => {
        if (server) {
            return url.replace(/\/+$/, '') === server.replace(/\/+$/, '');
        }
        return flag(values, 'local') ? isLocalUrl(url) : true;
    };
    rooms = rooms.filter((room) => matchesRelay(room.serverUrl));
    const knownIds = new Set(store.rooms().map((room) => room.roomId));
    const networkSearch = specificRoom ? undefined : networkRoomSearch(store, server);
    const [result, network] = await Promise.all([
        findRooms(store, {rooms}),
        networkSearch ? networkSearch(knownIds, AbortSignal.timeout(3_000)).catch((error: unknown) => error instanceof Error ? error : new Error(String(error))) : []
    ]);
    if (flag(values, 'active')) {
        result.rooms = result.rooms.filter((room) => room.active === true);
        result.count = result.rooms.length;
    }
    const networkMatches = network instanceof Error ? [] : network.filter((match) => !knownIds.has(match.room.roomId) && matchesRelay(match.url) && (!flag(values, 'active') || match.room.participantCount > 0));
    if (flag(values, 'json')) {
        json({
            ...result,
            network: network instanceof Error ? null : networkMatches,
            networkError: network instanceof Error ? network.message : null
        });
    } else {
        if (result.count > 0 || networkMatches.length === 0) {
            out(formatFoundRooms(result));
            if (networkMatches.length > 0) {
                out('');
            }
        }
        if (network instanceof Error) {
            note(`could not list rooms on the local network: ${network.message}`);
        } else if (networkMatches.length > 0) {
            renderNetworkRooms(networkMatches);
        }
    }
    return 0;
}

async function findOnline(store: LocalStore, values: Values): Promise<number> {
    const {server, rooms} = await onlineRooms(store);
    if (flag(values, 'json')) {
        json({server, count: rooms.length, rooms});
        return 0;
    }
    if (rooms.length === 0) {
        out('Your account has no rooms yet. Create one with: pairlobby create online --name <name>');
        return 0;
    }
    for (const room of rooms) {
        const people = room.participants.map((participant) => `${participant.displayName}${participant.kind === 'agent' ? ' (agent)' : ''}`).join(', ') || 'nobody joined';
        const state = room.lifecycle === 'open' ? '' : ` · ${room.lifecycle}`;
        out(`${room.name}  ${room.roomId}${room.owner ? ' · yours' : ''}${room.shared ? ' · shared with you' : ''}${room.private ? ' · private' : ''}${state}`);
        out(`  ${people}`);
    }
    out('');
    out('Join from this device: pairlobby join online <room name or id> [--runtime codex|claude|qwen]');
    return 0;
}

function parseExpirySpec(spec: string): number | null {
    try {
        return parseExpiry(spec);
    } catch (error) {
        throw new UsageError(error instanceof WhenError ? error.message : String(error));
    }
}

/**
 * Opens a room to read-only visitors, or closes it again.
 *
 * This makes the room id enough to get in, which turns an identifier that is
 * printed by `list`, by errors, and in logs into a credential. The warning is
 * printed at the moment of opting in because that is the only moment anyone is
 * thinking about it.
 */
/** Lets anyone on the relay's local network or tailnet join by name, as a member; --off stops it. */
async function setLocalJoin(store: LocalStore, values: Values, reference?: string): Promise<number> {
    const room = resolveRoom(store, reference ?? str(values, 'room'));
    const localJoin = !flag(values, 'off');
    const client = new PairLobbyClient(room.serverUrl);
    if (localJoin) {
        await requireRelayFeature(client, 'local-join', 'joining by name');
    }
    const credential = controllerCredential(store, room);
    if (!(await switchByType(client, room.roomId, credential, localJoin ? 'public' : null, 'public'))) {
        await client.setLocalJoin(room.roomId, credential, localJoin);
    }
    if (flag(values, 'json')) {
        json({roomId: room.roomId, localJoin});
        return 0;
    }
    if (!localJoin) {
        out(`${room.name} can no longer be joined by name. Members who joined that way stay until you remove them.`);
        return 0;
    }
    out(`${room.name} is open to the local network.`);
    await printLocalJoin(room.serverUrl, room.name, room.roomId);
    return 0;
}

/** How other devices join an open-local room, and whether this relay can actually be reached by them. */
async function printLocalJoin(serverUrl: string, name: string, roomId: string): Promise<void> {
    const target = await shareTarget(serverUrl);
    const simple = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name) && !normalizeInviteCode(name) && !name.startsWith('rm_') && name !== 'local' && name !== 'online';
    out('');
    out(simple ? `  pairlobby join ${name}` : `  pairlobby join local ${roomId} --server ${target.serverUrl}`);
    out('');
    note('anyone on this relay\'s local network or tailnet can join by that name as a member who can send messages.');
    note('Locking the room still refuses them; close it again with: pairlobby open-local <room> --off');
    if (target.localOnly) {
        note('this relay only listens on this device, so other devices cannot reach it yet: pairlobby settings network-sharing tailscale (or lan), then restart the relay');
    }
}

/**
 * In a room with a type, `open` and `open-local` are part of the type, so they change it: on makes
 * the room `on`'s type, off makes a room of that type private. False for a room without a type.
 */
async function switchByType(client: PairLobbyClient, roomId: string, credential: string, on: RoomType | null, turnedOff: RoomType): Promise<boolean> {
    const snapshot = await client.snapshot(roomId, credential);
    const current = snapshot.policy.type;
    if (!current) {
        return false;
    }
    const wanted = on ?? (current === turnedOff ? 'private' : current);
    if (wanted !== current) {
        await client.setRoomType(roomId, credential, wanted);
    }
    return true;
}

async function setAccess(store: LocalStore, values: Values, reference?: string): Promise<number> {
    const room = resolveRoom(store, reference ?? str(values, 'room'));
    const joinPolicy = flag(values, 'off') ? ('invite_only' as const) : ('open_to_guests' as const);
    const credential = controllerCredential(store, room);
    const client = new PairLobbyClient(room.serverUrl);
    if (!(await switchByType(client, room.roomId, credential, joinPolicy === 'open_to_guests' ? 'protected' : null, 'protected'))) {
        await client.setJoinPolicy(room.roomId, credential, joinPolicy);
    }

    if (flag(values, 'json')) {
        json({roomId: room.roomId, joinPolicy});
        return 0;
    }
    if (joinPolicy === 'invite_only') {
        out(`${room.name} is invite only again. Existing visitors keep their access until you remove them.`);
        return 0;
    }
    out(`${room.name} is open to visitors.`);
    out('');
    out(`  pairlobby join ${room.roomId}`);
    out('');
    note('anyone holding that room id can now read the whole transcript. Visitors cannot send,');
    note('hand over, or control anything. Close it again with: pairlobby open <room> --off');
    return 0;
}

/** The menu form of `expiry`, for when you would rather not phrase a time. */
async function expireInteractive(store: LocalStore, values: Values, reference?: string): Promise<number> {
    const room = resolveRoom(store, reference ?? str(values, 'room'));
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        throw new UsageError('pairlobby expire needs a terminal; use "pairlobby expiry <room> <when>" instead');
    }
    const credential = controllerCredential(store, room);
    const client = new PairLobbyClient(room.serverUrl);
    const snapshot = await client.snapshot(room.roomId, credential);

    const chosen = await pickExpiry(room.name, snapshot.expiresAt);
    // Backing out and confirming what was already set are both "no change"; only
    // the first is a cancellation, and neither is an error.
    if (chosen === undefined || chosen === snapshot.expiresAt) {
        note('left unchanged');
        return 0;
    }
    await client.setExpiry(room.roomId, credential, chosen);
    store.upsertRoom({...room, expiresAt: chosen});
    out(chosen === null ? `${room.name} will not expire` : `${room.name} expires ${new Date(chosen).toLocaleString()}`);
    return 0;
}

/** Shows or sets when a room expires. */
async function expiryCommand(store: LocalStore, values: Values, args: string[]): Promise<number> {
    // The room is optional, so `expiry in 2 days` works when only one room is
    // active. A first word that parses as part of a time spec is not a room name.
    const looksLikeSpec = (word: string | undefined) => word !== undefined && /^(never|none|off|no|permanent|forever|in|at|on|\d)/i.test(word);
    const reference = looksLikeSpec(args[0]) ? undefined : args[0];
    const spec = (looksLikeSpec(args[0]) ? args : args.slice(1)).join(' ').trim();
    const room = resolveRoom(store, reference ?? str(values, 'room'));

    if (spec.length === 0) {
        const client = new PairLobbyClient(room.serverUrl);
        const credential = store.credential(room.roomId, 'controller') ?? room.sessions.map((session) => store.credential(room.roomId, session.sessionId)).find(Boolean);
        if (!credential) {
            throw new UsageError(`no credential for ${room.name} on this device`);
        }
        const snapshot = await client.snapshot(room.roomId, credential);
        if (flag(values, 'json')) {
            json({roomId: room.roomId, expiresAt: snapshot.expiresAt});
            return 0;
        }
        out(snapshot.expiresAt === null ? `${room.name} never expires` : `${room.name} expires ${new Date(snapshot.expiresAt).toLocaleString()}`);
        return 0;
    }

    const expiresAt = parseExpirySpec(spec);
    const credential = controllerCredential(store, room);
    await new PairLobbyClient(room.serverUrl).setExpiry(room.roomId, credential, expiresAt);
    store.upsertRoom({...room, expiresAt});

    if (flag(values, 'json')) {
        json({roomId: room.roomId, expiresAt});
        return 0;
    }
    out(expiresAt === null ? `${room.name} will not expire` : `${room.name} expires ${new Date(expiresAt).toLocaleString()}`);
    return 0;
}

async function renameSelf(store: LocalStore, values: Values, name: string): Promise<number> {
    if (!name.trim()) {
        throw new UsageError('Usage: pairlobby rename-self <new name> --room <room> --session <session>');
    }
    const displayName = validatedName(name);
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const current = await client.snapshot(room.roomId, credential);
    if (!current.renameSelfSupported) {
        throw new UsageError('Update this relay before using rename-self.');
    }
    const snapshot = await client.renameSelf(room.roomId, credential, displayName, 'room');
    store.updateSessionName(room.roomId, session.sessionId, displayName, 'room');
    if (flag(values, 'json')) {
        json({roomId: room.roomId, sessionId: session.sessionId, participantId: session.participantId, displayName, nameSource: 'room'});
    } else {
        out(`Your name in ${snapshot.name} is now ${displayName}.`);
    }
    return 0;
}

async function renameRoom(store: LocalStore, values: Values, reference: string | undefined, name: string): Promise<number> {
    if (!reference) {
        throw new UsageError('pairlobby name needs a room and a new name');
    }
    const room = resolveRoom(store, reference);
    if (name.trim().length === 0) {
        throw new UsageError(`pairlobby name ${reference} <new name>`);
    }
    const credential = controllerCredential(store, room);
    await new PairLobbyClient(room.serverUrl).rename(room.roomId, credential, name.trim());
    store.upsertRoom({...room, name: name.trim()});

    if (flag(values, 'json')) {
        json({roomId: room.roomId, name: name.trim(), previousName: room.name});
        return 0;
    }
    out(`${room.name} is now ${name.trim()}`);
    return 0;
}

/**
 * Deletes a room. The server makes it inaccessible immediately; physical cleanup
 * may lag, which is why the local registry entry goes at the same time rather
 * than waiting for a later confirmation.
 */
async function deleteRoom(store: LocalStore, values: Values, reference: string | undefined): Promise<number> {
    if (!reference) {
        throw new UsageError('pairlobby delete needs a room');
    }
    const room = resolveRoom(store, reference);
    // Refuses here, before the question, when this device does not own the room.
    const owner = controllerCredential(store, room);
    const confirm = store.settings().confirmDelete && !flag(values, 'force') && !flag(values, 'json') && process.stdin.isTTY;
    const others = await occupants(room, owner);
    if (others.length > 0 ? store.settings().leaveOccupiedRooms : !store.settings().deleteEmptyRooms) {
        return leaveInstead(store, values, room, others, confirm);
    }
    if (confirm) {
        const {createInterface} = await import('node:readline/promises');
        const terminal = createInterface({input: process.stdin, output: process.stdout});
        const answer = await terminal.question(`Delete ${room.name} (${room.roomId}) and its history? This cannot be undone. [y/N] `);
        terminal.close();
        if (answer.trim().toLowerCase() !== 'y') {
            note('left alone');
            return 0;
        }
    }
    if ((await deleteListedRoom(store, room.roomId)) === 'already_gone') {
        out(`${room.name} was already gone; removed it from this device.`);
        return 0;
    }

    if (flag(values, 'json')) {
        json({roomId: room.roomId, deleted: true});
        return 0;
    }
    out(`Deleted ${room.name}`);
    return 0;
}

/** Who besides this device is still in the room; none when the relay cannot say, so deleting reports that itself. */
async function occupants(room: RoomEntry, owner: string): Promise<ParticipantView[]> {
    const client = new PairLobbyClient(room.serverUrl);
    try {
        return othersInRoom(room, await client.snapshot(room.roomId, owner));
    } catch {
        return [];
    } finally {
        client.closeLive();
    }
}

/**
 * `pairlobby delete` when this device's settings keep the room: others are still in it
 * (leave-occupied-rooms), or no one is and delete-empty-rooms is off. The device leaves it.
 */
async function leaveInstead(store: LocalStore, values: Values, room: RoomEntry, others: ParticipantView[], confirm: boolean): Promise<number> {
    const why = others.length > 0 ? `${namesOf(others)} ${others.length === 1 ? 'is' : 'are'} still in ${room.name}, so it is not deleted` : `delete-empty-rooms is off, so ${room.name} stays on its relay`;
    if (confirm) {
        const {createInterface} = await import('node:readline/promises');
        const terminal = createInterface({input: process.stdin, output: process.stdout});
        const answer = await terminal.question(`${why[0]!.toUpperCase()}${why.slice(1)}. Leave it and remove it from your rooms? This device no longer owns it afterwards. [y/N] `);
        terminal.close();
        if (answer.trim().toLowerCase() !== 'y') {
            note('left alone');
            return 0;
        }
    }
    await forgetListedRoom(store, room.roomId);
    if (flag(values, 'json')) {
        json({roomId: room.roomId, deleted: false, left: true, others: others.length});
        return 0;
    }
    out(`Left ${room.name}: ${why}.`);
    note(others.length > 0 ? 'to delete rooms others are in, run pairlobby settings leave-occupied-rooms off' : 'to delete rooms no one is in, run pairlobby settings delete-empty-rooms on');
    return 0;
}

/**
 * Resolves who is joining: explicit flags first, then the device profile, then
 * what the environment reveals.
 *
 * The profile is deliberately ignored when a runtime is detected and the profile
 * is a human's. Otherwise an agent running `pairlobby join` in a shell its owner
 * configured would join wearing the owner's name and human role — quietly
 * granting itself an identity the room has no other way to question.
 */
function identityFrom(store: LocalStore, values: Values, fallbackName: string): LocalIdentity {
    const detected = detectRuntime();
    const profile = store.profile();
    const profileApplies = flag(values, 'human') || !((detected.runtime !== undefined || str(values, 'runtime')) && profile.kind === 'human');

    // Who is at the keyboard: an agent shelling out either declares a runtime or
    // has no terminal. A person on a TTY with neither is a person, and defaulting
    // them to "agent" made rooms report zero people in them.
    const looksLikeAgent = detected.runtime !== undefined || str(values, 'runtime') !== undefined || process.stdin.isTTY !== true;
    const kind = flag(values, 'human') ? 'human' : flag(values, 'agent') ? 'agent' : (profileApplies && profile.kind) || (looksLikeAgent ? 'agent' : 'human');
    const agentRuntime = str(values, 'runtime') ?? detected.runtime;
    const displayName = str(values, 'as') ?? (profileApplies ? profile.displayName : undefined) ?? (kind === 'human' ? osUserName() : agentRuntime ? agentName(agentRuntime) : fallbackName);
    const runtime = str(values, 'runtime') ?? (kind === 'human' ? undefined : (profile.runtime ?? detected.runtime));
    const capabilities: AdapterCapabilities | undefined = runtime ? {deliverUnsolicited: false, cancelTurn: false, cancelTool: false, runtime} : undefined;
    return {displayName: validatedName(displayName), nameSource: str(values, 'as') !== undefined ? 'room' : 'profile', kind, sessionId: newId('session'), ...(capabilities ? {capabilities} : {})};
}


async function noteSettingsPush(store: LocalStore): Promise<void> {
    const line = await pushSettingsNote(store);
    if (line) {
        note(line);
    }
}

async function askLine(question: string): Promise<string> {
    const {createInterface} = await import('node:readline/promises');
    const terminal = createInterface({input: process.stdin, output: process.stdout});
    try {
        return await terminal.question(question);
    } finally {
        terminal.close();
    }
}

/** A person logging in at a terminal is asked about settings sync; agents and scripts are not, and sync stays off for them. */
async function afterLogin(store: LocalStore): Promise<void> {
    if (activeEndpoint(store).loginMode !== 'browser' || detectRuntime().runtime !== undefined) {
        return;
    }
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        note('Settings sync is off on this device; pairlobby settings sync on keeps your preferences with your account.');
        return;
    }
    const outcome = await offerSettingsSync(store, {ask: askLine, say: out});
    if (outcome) {
        out(`Settings sync is on.${outcome.applied.length > 0 ? ` Took from your account: ${syncedLabels(outcome.applied)}.` : ''}`);
    }
}

/** Interactive launches take the account's newer settings first. Offline or slow, the launch goes on with what this device has. */
async function syncAtLaunch(store: LocalStore, values: Values): Promise<void> {
    if (flag(values, 'json') || !process.stdin.isTTY || !process.stdout.isTTY) {
        return;
    }
    try {
        const outcome = await syncSettings(store);
        if (outcome && outcome.applied.length > 0) {
            note(`Updated from your account: ${syncedLabels(outcome.applied)}.`);
        }
    } catch {
        // The next launch or change tries again; nothing local is lost.
    }
}

async function settingsSyncCommand(store: LocalStore, values: Values, action = 'status'): Promise<number> {
    if (action === 'status') {
        const status = syncStatus(store);
        if (flag(values, 'json')) {
            json(status);
            return 0;
        }
        out(!status.loggedIn ? `Settings sync: off (not logged in to ${status.endpoint}; pairlobby login)` : status.enabled ? `Settings sync: on with your ${status.endpoint} account${status.pending.length > 0 ? `; waiting to send ${syncedLabels(status.pending)}` : ''}` : 'Settings sync: off (pairlobby settings sync on)');
        return 0;
    }
    if (action === 'off') {
        const removed = disableSync(store);
        flag(values, 'json') ? json({enabled: false}) : out(removed ? 'Settings sync is off. This device keeps its current settings.' : 'Settings sync was already off.');
        return 0;
    }
    if (action !== 'on') {
        throw new UsageError('pairlobby settings sync on|off|status [--from account|device]');
    }
    const from = str(values, 'from');
    if (from !== undefined && from !== 'account' && from !== 'device') {
        throw new UsageError('--from takes account or device');
    }
    let document;
    try {
        document = await fetchAccountSettings(store);
    } catch (error) {
        if (error instanceof SettingsSyncUnavailable) {
            throw new UsageError(error.message);
        }
        throw error;
    }
    const differences = settingDifferences(store, document);
    let source = from as 'account' | 'device' | undefined;
    if (!source && (differences.length === 0 || Object.keys(document.settings).length === 0)) {
        source = 'device';
    }
    if (!source) {
        if (flag(values, 'json') || !process.stdin.isTTY) {
            throw new UsageError(`This device and your account differ on ${differences.map((difference) => difference.label).join(', ')}; pass --from account or --from device`);
        }
        out('Your account has its own settings. Where they differ:');
        for (const difference of differences) {
            out(`  ${difference.label}: this device ${difference.device}, account ${difference.account}`);
        }
        const answer = (await askLine('[a] use the account\'s settings, [d] keep this device\'s and send them: ')).trim().toLowerCase();
        source = answer === 'a' || answer === 'account' ? 'account' : answer === 'd' || answer === 'device' ? 'device' : undefined;
        if (!source) {
            out('Nothing changed; settings sync is still off.');
            return 0;
        }
    }
    const outcome = await enableSync(store, source, document);
    if (flag(values, 'json')) {
        json({enabled: true, ...outcome});
        return 0;
    }
    out(`Settings sync is on.${outcome.applied.length > 0 ? ` Took from your account: ${syncedLabels(outcome.applied)}.` : ''}`);
    return 0;
}

async function settingsCommand(store: LocalStore, values: Values, key?: string, value?: string): Promise<number> {
    const caller = {agent: flag(values, 'agent'), runtime: str(values, 'runtime'), sessionId: str(values, 'session')};
    if (key === 'sync') {
        return settingsSyncCommand(store, values, value);
    }
    if (flag(values, 'reset')) {
        store.resetSettings();
        note('settings reset to defaults. Network sharing is now LAN on the next relay start.');
        await noteSettingsPush(store);
        return 0;
    }
    if (key !== undefined) {
        const definition = SETTING_KEYS[key];
        if (!definition) {
            throw new UsageError(`unknown setting "${key}"; known settings: ${Object.keys(SETTING_KEYS).join(', ')}`);
        }
        if (value === undefined) {
            throw new UsageError(`pairlobby settings ${key} <value>`);
        }
        if (definition.field === 'allowManualReceive') {
            assertManualReceiveSettingChange(manualReceiveCaller(store, caller));
        }
        const parsed = parseSettingValue(key, definition, value);
        validateManagedSettings({...store.settings(), [definition.field]: parsed});
        store.setSettings({[definition.field]: parsed} as Partial<Settings>);
        note(`${key} is now ${describeSettingValue(definition, parsed)}`);
        await noteSettingsPush(store);
        if (key === 'network-sharing') {
            note(NETWORK_SHARING_RESTART);
        }
        if (flag(values, 'apply-existing')) {
            if (key !== 'auto-close') {
                throw new UsageError('--apply-existing only applies to auto-close');
            }
            const outcomes = await applyAutoCloseToRooms(store, parseAutoClose(String(parsed)));
            if (flag(values, 'json')) {
                json({setting: key, value: parsed, rooms: outcomes});
                return 0;
            }
            note(`applying to ${outcomes.length} saved room(s): ${summarizeBulk(outcomes)}`);
            for (const outcome of outcomes) {
                out(`${outcome.result.padEnd(11)} ${outcome.name} (${outcome.roomId}) — ${outcome.detail}`);
            }
        }
        return 0;
    }
    if (!flag(values, 'json') && process.stdin.isTTY && process.stdout.isTTY) {
        await runSettingsMenu(store, caller);
        return 0;
    }
    const settings = store.settings();
    if (flag(values, 'json')) {
        json(settings);
        return 0;
    }
    const width = Math.max(...Object.keys(SETTING_KEYS).map((name) => name.length));
    for (const [name, definition] of Object.entries(SETTING_KEYS)) {
        out(`${name.padEnd(width)}  ${describeSettingValue(definition, settings[definition.field])}`);
        out(`${' '.repeat(width)}  ${definition.help}`);
    }
    out('');
    note('pairlobby settings <name> <value>   ·   pairlobby settings --reset   ·   run in a terminal for the interactive menu');
    return 0;
}





/**
 * Drops a room from this device without touching the server. The room may still
 * exist and other participants are unaffected — this is how you get rid of a
 * record for a relay that is gone, which `delete` cannot do because `delete`
 * needs the server to answer.
 */
function forgetRoom(store: LocalStore, values: Values, reference: string | undefined): number {
    if (!reference) {
        throw new UsageError('pairlobby forget needs a room');
    }
    const room = resolveRoom(store, reference);
    store.forgetRoom(room.roomId);
    if (flag(values, 'json')) {
        json({roomId: room.roomId, forgotten: true});
        return 0;
    }
    out(`Forgot ${room.name} on this device.`);
    note('the room itself is untouched; it expires on its own schedule');
    return 0;
}

function validatedName(name: string): string {
    const parsed = ParticipantName.safeParse(name);
    if (!parsed.success) {
        throw new UsageError('Use a name of 1–64 characters without control characters; all is reserved.');
    }
    return parsed.data;
}

function invitationTerms(invitation: ReceivedInvitation): string {
    const agents = invitation.agents === 0 ? 'no agents' : `may bring ${invitation.agents} agent${invitation.agents === 1 ? '' : 's'}`;
    return `${invitation.role === 'guest' ? 'read-only visitor' : 'member'}, ${agents}`;
}

/**
 * Invitations this account received: list them, accept one, or decline one.
 * Answering is for a person. An agent may list them and tell its person, but
 * joining a room on someone's say-so is not an agent's decision.
 */
async function invitationsCommand(store: LocalStore, values: Values, action?: string, reference?: string): Promise<number> {
    if (action === undefined) {
        const invitations = await receivedInvitations(store);
        rememberInvitations(store, invitations);
        // The detached half of the reminder: the list is saved, and nothing is printed.
        if (flag(values, 'background')) {
            return 0;
        }
        if (flag(values, 'json')) {
            json({count: invitations.length, invitations});
            return 0;
        }
        if (invitations.length === 0) {
            out('No invitations waiting.');
            return 0;
        }
        for (const invitation of invitations) {
            out(`${invitation.roomName}  ${invitation.roomId}`);
            out(`  invited by ${invitation.invitedBy} · ${invitationTerms(invitation)} · expires ${new Date(invitation.expiresAt).toLocaleDateString()}`);
        }
        out('');
        out('Accept:  pairlobby invitations accept <room name or id>');
        out('Decline: pairlobby invitations decline <room name or id>');
        return 0;
    }
    if (!['accept', 'decline'].includes(action) || !reference) {
        throw new UsageError('pairlobby invitations, pairlobby invitations accept <room>, or pairlobby invitations decline <room>');
    }
    if (detectRuntime().runtime !== undefined && !flag(values, 'human')) {
        throw new UsageError('An invitation is answered by a person, not an agent. Tell your person about it; they run this in their own terminal (or add --human if a person is typing here).');
    }
    const received = await receivedInvitations(store);
    const invitation = matchInvitation(received, reference);
    // Once it is answered, either way, it is no longer waiting.
    const answered = () => rememberInvitations(store, received.filter((candidate) => candidate.id !== invitation.id));
    if (action === 'decline') {
        await declineInvitation(store, invitation.id);
        answered();
        if (flag(values, 'json')) {
            json({roomId: invitation.roomId, declined: true});
            return 0;
        }
        out(`Declined the invitation to ${invitation.roomName}.`);
        return 0;
    }
    const accepted = await acceptInvitation(store, invitation.id);
    answered();
    if (flag(values, 'json')) {
        json({...accepted, accepted: true});
        return 0;
    }
    out(`Accepted. ${accepted.roomName} is now one of your account's rooms${accepted.role === 'guest' ? ', as a read-only visitor' : ''}.`);
    out('');
    out(`  pairlobby join online ${accepted.roomId}                      # your terminal`);
    if (accepted.role !== 'guest' && invitation.agents > 0) {
        out(`  pairlobby join online ${accepted.roomId} --runtime claude     # an agent, up to ${invitation.agents} at once`);
    }
    return 0;
}

/** Shows or sets this device's default identity, and with --username the account's handle. */
async function profileCommand(store: LocalStore, values: Values): Promise<number> {
    if (str(values, 'username') !== undefined) {
        requireAccountApi(store, 'profile --username');
        const handle = await setHandle(store, str(values, 'username')!);
        if (flag(values, 'json')) {
            json({handle});
            return 0;
        }
        out(`Your handle is @${handle}. Room owners invite you with /invite @${handle}.`);
        return 0;
    }
    if (flag(values, 'clear')) {
        store.clearProfile();
        note('profile cleared');
        await noteSettingsPush(store);
        return 0;
    }
    const update = {
        ...(str(values, 'as') !== undefined ? {displayName: validatedName(str(values, 'as')!)} : {}),
        ...(flag(values, 'human') ? {kind: 'human' as const} : flag(values, 'agent') ? {kind: 'agent' as const} : {}),
        ...(str(values, 'runtime') !== undefined ? {runtime: str(values, 'runtime')!} : {}),
        ...(str(values, 'server') !== undefined ? {server: str(values, 'server')!} : {})
    };
    const profile = Object.keys(update).length > 0 ? store.setProfile(update) : store.profile();
    if (update.displayName !== undefined) {
        await noteSettingsPush(store);
    }

    if (flag(values, 'json')) {
        json(profile);
        return 0;
    }
    if (Object.keys(profile).length === 0) {
        out('No profile set on this device.');
        out('');
        out('  pairlobby profile --as hugo --human      then plain "pairlobby join <code>" works');
        return 0;
    }
    out(`name     ${profile.displayName ?? '(unset)'}`);
    out(`kind     ${profile.kind ?? '(unset)'}`);
    if (profile.runtime) {
        out(`runtime  ${profile.runtime}`);
    }
    if (profile.server) {
        out(`server   ${profile.server}`);
    }
    if (profile.kind === 'human') {
        note('a detected agent runtime ignores this profile, so agents never join as you');
    }
    return 0;
}

/**
 * Local-only detail about where this session is running. It goes in the device
 * registry and never to the relay: a runtime conversation id is how the owner
 * finds their own agent, not something other participants need.
 */
/** A person's login name beats "agent" as a default label for a person. */
function localDetail(values: Values): LocalRuntimeDetail {
    const detected = detectRuntime();
    // A conversation id is only inherited when this really is the detected runtime
    // talking. A human, or an agent declaring a different runtime, would otherwise
    // be labelled with whichever session happened to spawn the shell — exactly the
    // confusion the field exists to remove.
    const declared = str(values, 'runtime');
    const detectionApplies = !flag(values, 'human') && (declared === undefined || sameRuntime(declared, detected.runtime));
    const conversationId = str(values, 'conversation') ?? (detectionApplies ? detected.conversationId : undefined);
    const runtime = declared ?? (flag(values, 'human') ? undefined : detected.runtime);
    return {...(runtime ? {runtime} : {}), ...(conversationId ? {conversationId} : {}), ...(detected.terminal ? {terminal: detected.terminal} : {}), pid: detected.pid};
}

async function enableReceiver(store: LocalStore, values: Values, room: JoinedRoom['room'], sessionId: string, opened = false): Promise<EnabledReceiver> {
    const {roomId} = room;
    const {session} = select(store, roomId, sessionId);
    if (session.kind !== 'agent' || session.role === 'guest') {
        return {receiver: null, warning: null};
    }
    if (flag(values, 'manual-receive')) {
        const manualReceiveWarning = 'Automatic receiver startup was skipped (--manual-receive). Without a running receiver or channel, this agent needs explicit reads and cannot wake on room messages.';
        note(manualReceiveWarning);
        return {receiver: null, warning: null, manualReceiveWarning};
    }
    if (!receiverRuntimeName(session.runtime)) {
        return {receiver: null, warning: null};
    }
    // The join has already committed. A second network read must not strand the saved membership.
    const warning = opened ? publicRoomWarning(room.name) : publicRoomNotice(room);
    if (warning && !flag(values, 'json')) {
        note(warning);
    }
    const receiver = await startReceiver(store, roomId, sessionId, receiverStartOptions(values));
    if (!flag(values, 'json')) {
        const name = receiver.runtime === 'claude' ? 'Claude' : receiver.runtime === 'qwen' ? 'Qwen' : 'Codex';
        if (receiver.state === 'reconnecting') {
            note('The receiver will reconnect to this room automatically. No need to join again.');
        } else if (receiver.state === 'paused') {
            note('The receiver is connected. A room pause or mute is holding requests.');
        } else {
            note(`Automatic receiver available. Room requests run in a managed ${name} session; no reader or listening agent is needed.`);
        }
    }
    return {receiver, warning};
}

/** The receiver a join or create started, and what listening in a public room means. */
type EnabledReceiver = {receiver: ReceiverStatus | null; warning: string | null; manualReceiveWarning?: string};

function receiverStartOptions(values: Values): ReceiverStartOptions {
    const model = str(values, 'model');
    const workdir = str(values, 'workdir');
    const effort = str(values, 'effort');
    const idle = str(values, 'task-idle-timeout');
    const absolute = str(values, 'task-timeout');
    return {
        ...(model ? {model} : {}),
        ...(workdir ? {workdir} : {}),
        ...(effort ? {effort} : {}),
        ...(idle ? {idleTimeoutMs: parseManagedDuration('task-idle-timeout', idle)} : {}),
        ...(absolute ? {absoluteTimeoutMs: parseManagedDuration('task-timeout', absolute)} : {})
    };
}

/** Applies this device's defaults for new rooms; a relay that refuses one keeps the room and says so. `untypedAccess` is the type a relay without room types should be given through its switches. */
async function applyRoomDefaults(client: PairLobbyClient, roomId: string, controller: string, settings: Settings, untypedAccess: RoomType | null): Promise<void> {
    const changes: [string, () => Promise<unknown>][] = [];
    if (settings.defaultTurnMode === 'parallel') {
        changes.push(['parallel replies', () => client.setTurnMode(roomId, controller, 'parallel')]);
    }
    if (settings.defaultAutoClose !== 'off') {
        changes.push([`auto-close (${settings.defaultAutoClose})`, () => client.setAutoClose(roomId, controller, parseAutoClose(settings.defaultAutoClose))]);
    }
    if (settings.defaultInviteRole === 'guest') {
        changes.push(['read-only invitations', () => client.setInviteRole(roomId, controller, 'guest')]);
    }
    if (untypedAccess === 'protected') {
        changes.push(['open visitor access', () => client.setJoinPolicy(roomId, controller, 'open_to_guests')]);
    }
    if (untypedAccess === 'public') {
        changes.push(['a public room', () => client.setLocalJoin(roomId, controller, true)]);
    }
    if (untypedAccess === 'personal') {
        note('Room created as private: this relay has no room types, so it cannot be personal. Update the relay to use personal rooms.');
    }
    for (const [label, apply] of changes) {
        try {
            await apply();
        } catch (error) {
            note(`Room created, but the default for ${label} was not applied: ${error instanceof Error ? error.message : String(error)}. Change it with /settings in the room.`);
        }
    }
}

/** `--preset <name>` picks one, `--preset none` starts from the built-in defaults, and no flag uses this device's default preset. */
function roomPreset(store: LocalStore, name: string | undefined): RoomPreset | undefined {
    if (name === undefined) {
        return store.defaultPreset();
    }
    if (name.toLowerCase() === 'none') {
        return undefined;
    }
    const preset = store.preset(name);
    if (!preset) {
        throw new UsageError(`no preset named ${name}; "pairlobby presets" lists them`);
    }
    return preset;
}

async function createRoom(store: LocalStore, values: Values, online = false): Promise<number> {
    const name = str(values, 'name');
    if (!name) {
        throw new UsageError('pairlobby create needs --name');
    }
    if (online && (str(values, 'server') || flag(values, 'local'))) {
        throw new UsageError('online cannot be combined with --server or --local');
    }
    if (flag(values, 'private') && flag(values, 'public')) {
        throw new UsageError('use either --private or --public, not both');
    }
    if (flag(values, 'open-local') && online) {
        throw new UsageError('--open-local applies to rooms on your own relay; online rooms are shared through accounts');
    }
    if ((flag(values, 'private') || flag(values, 'public')) && !online) {
        throw new UsageError('--private and --public apply to online rooms: pairlobby create online --name <name> --private');
    }
    const settings = store.settings();
    const type = createType({type: str(values, 'type'), openLocal: flag(values, 'open-local'), online, restricted: flag(values, 'private'), settings});
    if (str(values, 'visible-to') !== undefined && online) {
        throw new UsageError('--visible-to applies to rooms on a relay with personal logins; online rooms use --private and --allow');
    }
    const visibleTo = str(values, 'visible-to') !== undefined ? parseVisibility(str(values, 'visible-to')!) : undefined;
    const preset = roomPreset(store, str(values, 'preset'));
    // The device defaults decide when neither flag is given; a public or protected default room type keeps online rooms open.
    const openByType = type === 'public' || type === 'protected';
    const privateRoom = online && (flag(values, 'private') || (settings.defaultPrivateOnline && !openByType && !flag(values, 'public')));
    if (str(values, 'allow') && !privateRoom) {
        throw new UsageError('--allow requires a private room (--private)');
    }
    if (online && !accountToken(store)) {
        throw new UsageError('Run pairlobby login to create an online room or use pairlobby create --local --name <name> on this device.');
    }
    const local = flag(values, 'local');
    const serverUrl = online ? (await onlineAccount(store)).server : resolveServer({server: str(values, 'server') ?? (local ? undefined : store.profile().server), local, fallback: endpointRelay(store)});
    const identity = identityFrom(store, values, 'agent');
    // A desktop relay can receive a one-use proof. The login stays at the configured endpoint.
    const issue = !online && type === 'private' && settings.sameAccountJoin
        ? networkIssuer(store, {unavailable: () => note('Account verification unavailable. Other devices will need an invite for this room.')})
        : undefined;
    const client = new PairLobbyClient(serverUrl, online ? accountToken(store) : createTokenFor(store, serverUrl), undefined, issue);
    if (flag(values, 'open-local')) {
        await requireRelayFeature(client, 'local-join', 'joining by name (--open-local)');
    }
    const requireOwnerInvite = online && !openByType && !settings.sameAccountJoin;
    if (requireOwnerInvite && !(await client.describe(true))?.features?.includes('owner-invite-required')) {
        throw new UsageError('This online relay cannot require an invite for your other devices. Update the relay before creating this room.');
    }
    const lifetime = settings.defaultRoomLifetimeMs;
    const expiresAt = str(values, 'expiry') !== undefined ? parseExpirySpec(str(values, 'expiry')!) : lifetime === null ? null : Date.now() + lifetime;
    const created = await client.createRoom(
        name,
        identity,
        expiresAt,
        online
            ? {
                  private: privateRoom,
                  ...(requireOwnerInvite ? {sameAccountJoin: false} : {}),
                  allowedAccounts: (str(values, 'allow') ?? '')
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean)
              }
            : undefined,
        type,
        visibleTo
    );

    store.upsertRoom({roomId: created.roomId, name, serverUrl, createdAt: created.room.createdAt, expiresAt: created.room.expiresAt, controls: true, sessions: []});
    // The controller credential stays on disk and out of the result an agent sees.
    store.putCredential(created.roomId, 'controller', created.controllerCredential);
    store.putCredential(created.roomId, identity.sessionId, created.participantCredential);
    store.addSession(created.roomId, {
        participantId: created.participantId,
        sessionId: identity.sessionId,
        displayName: identity.displayName,
        kind: identity.kind,
        role: 'member',
        joinedAt: created.room.createdAt,
        lastReadSeq: 0,
        cwd: process.cwd(),
        ...localDetail(values)
    });

    // A preset decides reply mode, invitations and auto-close in place of the device defaults for them.
    // Online rooms and rooms with a type already have their access; a room from an older relay gets the type through its switches.
    const typed = created.room.policy.type !== undefined;
    const untypedAccess = online || typed || flag(values, 'open-local') ? null : type ?? null;
    await applyRoomDefaults(client, created.roomId, created.controllerCredential, preset ? {...settings, defaultTurnMode: 'sequential', defaultInviteRole: 'member', defaultAutoClose: 'off'} : settings, untypedAccess);
    if (preset) {
        const changes = presetChanges(preset, await client.snapshot(created.roomId, created.participantCredential), {client, roomId: created.roomId});
        for (const line of await applyPresetChanges(changes, created.controllerCredential)) {
            if (line.includes(': not changed — ')) {
                note(`Room created, but preset ${preset.name} was not fully applied:${line}`);
            }
        }
    }
    let openLocal = typed && created.room.policy.localJoin === true;
    if (flag(values, 'open-local') && !typed) {
        try {
            await client.setLocalJoin(created.roomId, created.controllerCredential, true);
            openLocal = true;
        } catch (error) {
            note(`Room created, but it could not be opened to the local network: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    const {receiver, warning, manualReceiveWarning} = await enableReceiver(store, values, created.room, identity.sessionId, openLocal);
    const share = await joinCommand(serverUrl, created.invite.code);
    const accountJoinCommand = created.networkAccountJoin && !share.target.localOnly
        ? `pairlobby join local ${created.roomId} --server ${share.target.serverUrl}`
        : online && !requireOwnerInvite && activeEndpoint(store).loginMode === 'browser' ? `pairlobby join online ${created.roomId}` : undefined;
    if (flag(values, 'json')) {
        json({roomId: created.roomId, name, serverUrl, shareServerUrl: share.target.localOnly ? null : share.target.serverUrl, joinCommand: share.command, ...(accountJoinCommand ? {accountJoinCommand} : {}), participantId: created.participantId, sessionId: identity.sessionId, invite: created.invite, ...(flag(values, 'open-local') ? {localJoin: openLocal} : {}), ...localDetail(values), receiver, ...(warning ? {publicRoomWarning: warning} : {}), ...(manualReceiveWarning ? {manualReceiveWarning} : {})});
        return 0;
    }
    const detail = localDetail(values);
    out(`Room: ${name}`);
    out(`Invite: ${created.invite.code}  (single use)`);
    out(`Session: ${identity.sessionId}`);
    if (detail.conversationId) {
        out(`Conversation: ${detail.conversationId}`);
    }
    out('');
    out(`  ${share.command}`);
    if (accountJoinCommand) {
        out('Your other signed-in devices can join without using the invite.');
        out(`  ${accountJoinCommand}`);
    }
    if (share.target.localOnly) {
        note(localOnlyNote(share.target));
    }
    if (share.target.discoverable) {
        note(discoverableNote(created.invite.code));
    }
    if (openLocal && !online) {
        await printLocalJoin(serverUrl, name, created.roomId);
    }
    note('The controller credential for this room was stored on this device and is not printed.');
    return 0;
}

/** Names the login endpoint in use when it is not pairlobby.com, so a person always knows where a command goes. */
function announceEndpoint(store: LocalStore): void {
    const endpoint = activeEndpoint(store);
    if (endpoint.origin !== BUILT_IN_ORIGIN) {
        note(`Using ${endpoint.name} (${new URL(endpoint.origin).host})`);
    }
}

/** True when nothing on the command line, in the environment or in the profile says which relay to use. */
function namesNoRelay(store: LocalStore, values: Values): boolean {
    return !str(values, 'server') && !flag(values, 'local') && !process.env['PAIRLOBBY_SERVER'] && !store.profile().server;
}

async function discoverRelay(code: string): Promise<string> {
    const found = await findRelayForInvite(code);
    if (found !== DEFAULT_LOCAL_SERVER) {
        note(`found the relay for ${code} at ${found}`);
    }
    return found;
}

async function joinRoom(store: LocalStore, values: Values, code?: string, online = false, local = false): Promise<number> {
    if (!code) {
        throw new UsageError(local ? 'pairlobby join local needs a room name or id' : 'pairlobby join needs an invite code, a room name or the id of an open room');
    }
    if (online && (str(values, 'server') || flag(values, 'local'))) {
        throw new UsageError('online cannot be combined with --server or --local');
    }
    const link = online ? null : parseJoinLink(code);
    if (link && (str(values, 'server') || flag(values, 'local'))) {
        throw new UsageError('a join link already names its server; drop --server or --local');
    }
    if (link) {
        code = link.code;
    }
    // Neither a code, a room id nor a link: a room name, joined over the local network.
    if (!online && !link && !code.startsWith('rm_') && normalizeInviteCode(code) === null) {
        local = true;
    }
    if (local) {
        return joinLocalRoom(store, values, code);
    }
    // The account list grants direct entry. A public or protected team room can also be
    // joined by name even when this account has never had an individual invitation.
    let accountRoom: OnlineRoom | undefined;
    if (online && !isOnlineKey(code)) {
        const {rooms, server} = await onlineRooms(store);
        const reference = code.toLowerCase();
        if (!code.startsWith('rm_') && !rooms.some((room) => room.name.toLowerCase() === reference)) {
            try {
                return await joinLocalRoom(store, {...values, server}, code);
            } catch (error) {
                if (!(error instanceof NoLocalRoomError)) {
                    throw error;
                }
                // No team listing either. Keep the account-specific guidance for unanswered invites.
            }
        }
        accountRoom = matchOnlineRoom(rooms, code);
    }
    const relayDefault = online || link ? undefined : endpointRelay(store);
    const loopback = flag(values, 'local');
    let serverUrl: string;
    if (accountRoom) {
        serverUrl = accountRoom.server;
    } else if (online) {
        serverUrl = await resolveOnlineKey(store, code);
    } else if (link) {
        serverUrl = link.serverUrl;
    } else if (namesNoRelay(store, values) && !relayDefault && !code.startsWith('rm_')) {
        serverUrl = await discoverRelay(code);
    } else {
        const server = str(values, 'server') ?? (loopback ? undefined : store.profile().server);
        serverUrl = resolveServer({server, local: loopback, fallback: relayDefault});
    }
    const identity = identityFrom(store, values, 'agent');
    const token = accountTokenFor(store, serverUrl);
    const client = new PairLobbyClient(serverUrl, token);
    const useInviteName = str(values, 'as') === undefined && !(identity.kind === 'human' && store.profile().displayName);
    // A room id and an invite code are not confusable, so one command takes either.
    const joined = accountRoom
        ? await client.joinWithAccount(accountRoom.roomId, identity)
        : code.startsWith('rm_')
          ? await client.joinAsGuest(code, identity)
          : await client.redeemInvite(code, identity, undefined, useInviteName);
    return finishJoin(store, values, joined, serverUrl, identity, accountRoom || code.startsWith('rm_') ? undefined : code);
}

/**
 * Joins a room by name, or by id with --server: asks the relays this device can see and its
 * saved relay. A private account match joins as a member, and a protected room admits a visitor.
 */
async function joinLocalRoom(store: LocalStore, values: Values, reference: string): Promise<number> {
    const local = flag(values, 'local');
    const named = namesNoRelay(store, values) ? undefined : resolveServer({server: str(values, 'server') ?? (local ? undefined : store.profile().server), local});
    if (reference.startsWith('rm_') && !named) {
        throw new UsageError('joining by room id needs its relay: pairlobby join local <room-id> --server <address>');
    }
    const match = reference.startsWith('rm_')
        ? {url: named!, roomId: reference, checkAccount: true}
        : await findLocalRoom(reference, localRoomDeps(store), named).then((found) => ({url: found.url, roomId: found.room.roomId, checkAccount: found.room.type === 'private'}));
    if (!named && match.url !== DEFAULT_LOCAL_SERVER) {
        note(`found ${reference} at ${match.url}`);
    }
    const identity = identityFrom(store, values, 'agent');
    // The saved endpoint's relay may know people by their login rather than by where they connect from.
    const token = hostedAccountToken(store, match.url);
    const issue = !token && match.checkAccount ? networkIssuer(store) : undefined;
    const joined = await new PairLobbyClient(match.url, token, undefined, issue).joinOnLocalNetwork(match.roomId, identity);
    return finishJoin(store, values, joined, match.url, identity);
}

/** A client for the directory on the relay this device logs in to, with its login. */
function directoryClient(store: LocalStore, values: Values): PairLobbyClient {
    const server = resolveServer({server: str(values, 'server') ?? store.profile().server, local: flag(values, 'local'), fallback: endpointRelay(store)});
    const token = hostedAccountToken(store, server);
    if (!token) {
        throw new UsageError(`the directory needs your login to ${server}: run pairlobby login`);
    }
    return new PairLobbyClient(server, token);
}

/**
 * `pairlobby @handle` and `pairlobby directory`: the shared agents this member sees, one owner's or
 * everyone's. In a terminal, choosing one contacts it and opens chat with it; otherwise it prints them.
 */
async function directoryCommand(store: LocalStore, values: Values, owner?: string): Promise<number> {
    const client = directoryClient(store, values);
    await requireRelayFeature(client, 'directory-contact', 'the directory');
    const found = await client.directory(owner);
    if (flag(values, 'json')) {
        json(found);
        return 0;
    }
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true || found.listings.length === 0) {
        for (const line of directoryLines(found, owner)) {
            out(line);
        }
        return 0;
    }
    const chosen = await chooseFromMenu(owner ? `Agents @${owner} shares` : 'Shared agents', found.listings.map((listing) => ({label: listingLine(listing), hint: listingHint(listing), value: listing.listingId})));
    if (chosen === undefined) {
        return 0;
    }
    return contactListing(store, values, client, chosen, true);
}

/**
 * Contacts a shared agent: joins its room as this person, or reuses a saved seat there, and either
 * opens chat addressed to the agent or, for scripts, prints where the seat is.
 */
async function contactListing(store: LocalStore, values: Values, client: PairLobbyClient, listingId: string, openChat: boolean): Promise<number> {
    const contact = await client.contact(listingId);
    const saved = store.room(contact.roomId)?.sessions.find((session) => session.kind === 'human' && store.credential(contact.roomId, session.sessionId));
    let seat: {sessionId: string; participantId: string; credential: string};
    if (saved) {
        seat = {sessionId: saved.sessionId, participantId: saved.participantId, credential: store.credential(contact.roomId, saved.sessionId)!};
    } else {
        const identity = identityFrom(store, {...values, human: true}, 'person');
        const joined = await client.redeemInvite(contact.code, identity);
        saveJoinedMembership(store, values, joined, client.serverUrl, identity);
        seat = {sessionId: identity.sessionId, participantId: joined.participantId, credential: joined.participantCredential};
    }
    if (!openChat) {
        const result = {roomId: contact.roomId, roomName: contact.roomName, serverUrl: client.serverUrl, sessionId: seat.sessionId, participantId: seat.participantId, agentId: contact.agentId, agentName: contact.agentName, owner: contact.owner, contact: contact.contact, connection: contact.connection, reused: Boolean(saved)};
        if (flag(values, 'json')) {
            json(result);
        } else {
            out(contactBanner(contact));
            out(`Ask with: pairlobby send --room ${contact.roomId} --session ${seat.sessionId} --to ${contact.agentId} "<question>"`);
        }
        return 0;
    }
    return runChatRoom({store, client, roomId: contact.roomId, credential: seat.credential, sessionId: seat.sessionId, participantId: seat.participantId, requireHuman: true, recipientId: contact.agentId, banner: contactBanner(contact)});
}

/** Saves one successfully joined membership without deciding what the caller does next. */
function saveJoinedMembership(store: LocalStore, values: Values, joined: JoinedRoom, serverUrl: string, identity: LocalIdentity, code?: string): void {
    identity.displayName = joined.room.participants.find((participant) => participant.participantId === joined.participantId)?.displayName ?? identity.displayName;

    store.upsertRoom({
        roomId: joined.roomId,
        name: joined.room.name,
        serverUrl,
        createdAt: joined.room.createdAt,
        expiresAt: joined.room.expiresAt,
        controls: store.room(joined.roomId)?.controls ?? false,
        sessions: store.room(joined.roomId)?.sessions ?? []
    });
    store.putCredential(joined.roomId, identity.sessionId, joined.participantCredential);
    if (code) {
        store.putSessionInvite(joined.roomId, identity.sessionId, code);
    }
    store.addSession(joined.roomId, {
        participantId: joined.participantId,
        sessionId: identity.sessionId,
        displayName: identity.displayName,
        kind: identity.kind,
        role: joined.role,
        joinedAt: Date.now(),
        lastReadSeq: 0,
        cwd: process.cwd(),
        ...localDetail(values)
    });
}

/** Saves a new membership on this device, starts its receiver when it has one, then enters or describes the room. */
async function finishJoin(store: LocalStore, values: Values, joined: JoinedRoom, serverUrl: string, identity: LocalIdentity, code?: string): Promise<number> {
    saveJoinedMembership(store, values, joined, serverUrl, identity, code);

    const {receiver, warning, manualReceiveWarning} = await enableReceiver(store, values, joined.room, identity.sessionId);
    if (flag(values, 'json')) {
        json({
            roomId: joined.roomId,
            name: joined.room.name,
            serverUrl,
            participantId: joined.participantId,
            sessionId: identity.sessionId,
            role: joined.role,
            receiver,
            ...(warning ? {publicRoomWarning: warning} : {}),
            ...(manualReceiveWarning ? {manualReceiveWarning} : {}),
            ...localDetail(values),
            participants: joined.room.participants.map((participant) => ({participantId: participant.participantId, displayName: participant.displayName}))
        });
        return 0;
    }
    const detail = localDetail(values);
    // Joining a room means being in it. Only a machine caller — --json, a pipe,
    // or an explicit --no-follow — gets a printed snapshot and its prompt back.
    if (isInteractive(values) && !receiver) {
        note(`joined ${joined.room.name} as ${identity.displayName}${joined.role === 'guest' ? ' — read-only visitor' : ''}`);
        return chatRoom(store, {...values, room: joined.roomId, session: identity.sessionId});
    }
    out(`Joined ${joined.room.name} as ${identity.displayName}${joined.role === 'guest' ? ' (read-only visitor)' : ''}`);
    out(`Session: ${identity.sessionId}`);
    if (detail.conversationId) {
        out(`Conversation: ${detail.conversationId}`);
    }
    out('');
    renderSnapshot(joined.room);
    return 0;
}

async function sendMessage(store: LocalStore, values: Values, text: string): Promise<number> {
    const paths = list(values, 'file');
    const retention = parseFileRetention(str(values, 'file-retention'));
    if (retention && paths.length === 0) {
        throw new UsageError('--file-retention requires --file');
    }
    if (text.trim().length === 0 && paths.length === 0) {
        throw new UsageError('pairlobby send needs a message');
    }
    const wait = Number(str(values, 'wait-for-ack') ?? 30);
    if (!Number.isFinite(wait) || wait < 0 || wait > 300) {
        throw new UsageError('--wait-for-ack must be between 0 and 300 seconds');
    }
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const recipient = str(values, 'to');
    const replyTo = str(values, 'reply-to');
    if (replyTo) {
        return replyMessage(store, values, replyTo, text);
    }
    const snapshot = recipient || paths.length ? await client.snapshot(room.roomId, credential) : undefined;
    const attachments = paths.length ? await uploadFiles({client, roomId: room.roomId, credential, ...(retention ? {retention} : {})}, paths, snapshot!) : [];
    text = text.trim().length === 0 ? attachmentText(attachments) : text;
    const references = recipient?.split(',').map((name) => name.trim().replace(/^@/, '')).filter(Boolean) ?? [];
    if (recipient && !references.length) {
        throw new UsageError('--to needs one or more names, or all');
    }
    const everyone = references.length === 1 && references[0]!.toLowerCase() === 'all';
    const selected = everyone ? [] : [...new Set(references.map((reference) => resolveRecipient(snapshot!.participants, reference)))];
    const requested: RoutedChatMessage = everyone ? {text, recipientId: null, allRecipients: true} : selected.length > 1 ? {text, recipientId: null, recipientIds: selected} : {text, recipientId: selected[0] ?? null};
    const routed = snapshot && recipient ? routeForRoom(requested, snapshot.participants, session.participantId) : requested;
    const {recipientId, recipientIds, allRecipients} = routed;
    const group = Boolean(allRecipients || recipientIds);
    if (group && !snapshot?.groupTurnsSupported) {
        throw new UsageError('Update this relay before sending to multiple agents.');
    }
    if ((requested.allRecipients || requested.recipientIds) && !group) {
        note(recipientId ? 'only one agent was named, so the message goes to it; the people named read it in the room' : 'no agent to ask, so the message is posted to the room for everyone to read');
    }
    // The key is generated once so a retry after a lost response is a replay, not a second message.
    const result = await client.send(room.roomId, credential, {
        type: 'message',
        payload: {text, priority: 'normal', ...(attachments.length ? {attachments} : {})},
        idempotencyKey: newId('event'),
        ...(recipientId ? {recipientId} : {}),
        ...(allRecipients ? {allRecipients: true} : recipientIds ? {recipientIds} : {})
    });
    const {woken, failed} = await wakeOfflineReceivers(store, room.roomId, session.sessionId);
    if (woken.length) {
        note(`started ${woken.map((agent) => agent.displayName).join(', ')} again; ${woken.length === 1 ? 'its receiver was' : 'their receivers were'} not running`);
    }
    for (const {session: agent, reason} of failed) {
        note(`could not start ${agent.displayName}: ${reason}`);
    }

    const seconds = flag(values, 'no-wait') ? 0 : Number(str(values, 'wait-for-ack') ?? 30);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 300) {
        throw new UsageError('--wait-for-ack must be between 0 and 300 seconds');
    }
    let acknowledged = false;
    let queuedForTurn = false;
    const waitForGroup = group && str(values, 'wait-for-ack') !== undefined && !flag(values, 'no-wait');
    if (waitForGroup && seconds > 0) {
        const expected = new Set(result.event.recipientIds ?? []);
        const received = new Set<string>();
        const deadline = Date.now() + seconds * 1000;
        let cursor = result.event.seq;
        while (Date.now() < deadline) {
            if (snapshot?.receiptMode === 'watermark') {
                // No receipt events here: each recipient's request says it arrived, or has left the pending list by being answered.
                const pending = await client.pendingRequests(room.roomId, credential);
                for (const recipient of expected) {
                    const delivery = pending.find((request) => request.conversationId === result.event.eventId && request.to === recipient);
                    if (!delivery || delivery.receivedAt !== null) {
                        received.add(recipient);
                    }
                }
                if (received.size === expected.size) {
                    acknowledged = true;
                    break;
                }
                await sleep(Math.min(1000, Math.max(0, deadline - Date.now())));
                continue;
            }
            const page = await client.readEvents(room.roomId, credential, cursor);
            for (const event of page.events) {
                if (event.type === 'message.received' && event.payload.eventId === result.event.eventId && event.senderId && expected.has(event.senderId)) {
                    received.add(event.senderId);
                }
            }
            cursor = page.events.at(-1)?.seq ?? cursor;
            if (received.size === expected.size) {
                acknowledged = true;
                break;
            }
            if (!page.hasMore) {
                await sleep(Math.min(1000, Math.max(0, deadline - Date.now())));
            }
        }
    }
    if (recipientId && seconds > 0) {
        const deadline = Date.now() + seconds * 1000;
        note(`queued ${result.event.eventId}; waiting for the recipient's acknowledgement`);
        while (Date.now() < deadline) {
            const request = await client.request(room.roomId, credential, result.event.eventId);
            if (request.receivedAt !== null) {
                acknowledged = true;
                break;
            }
            if (request.failureAt) {
                break;
            }
            if (snapshot?.groupTurnsSupported) {
                const queue = await client.turnQueue(room.roomId, credential);
                const position = queue.entries.findIndex((entry) => entry.requestId === result.event.eventId);
                if (position > 0 || queue.entries[position]?.state === 'stalled') {
                    queuedForTurn = true;
                    break;
                }
            }
            await sleep(Math.min(1000, Math.max(0, deadline - Date.now())));
        }
    }
    const held = heldRecipients(snapshot?.participants ?? [], recipientId ? [recipientId] : result.event.recipientIds ?? []);
    const timedOut = (!!recipientId || waitForGroup) && seconds > 0 && !acknowledged && !queuedForTurn;
    if (flag(values, 'json')) {
        json({
            seq: result.event.seq,
            eventId: result.event.eventId,
            deduplicated: result.deduplicated,
            delivery: acknowledged ? 'acknowledged' : timedOut ? 'unconfirmed' : 'queued',
            requiresReply: !!recipientId || group,
            ...(group ? {recipientIds: result.event.recipientIds} : {}),
            ...(queuedForTurn ? {waitingForTurn: true} : {}),
            ...(held.length ? {heldAtSend: held} : {}),
            error: timedOut ? 'Recipient did not acknowledge before the deadline. The request is still queued; do not resend it as a new request.' : null
        });
    } else {
        note(
            acknowledged
                ? `acknowledged ${result.event.eventId}; a final reply is still required`
                : timedOut ? `DELIVERY UNCONFIRMED: ${result.event.eventId}. The request remains pending; check the recipient adapter.` : `queued ${result.event.eventId}`
        );
    }
    if (!flag(values, 'json')) {
        for (const person of held) {
            const reason = [person.paused && 'paused', person.muted && 'muted'].filter(Boolean).join(' and ');
            note(`${person.displayName} was ${reason} when sent. The relay holds work until the restriction is lifted. Do not resend or rejoin.`);
        }
    }
    return timedOut ? 1 : 0;
}

async function messageStatusCommand(store: LocalStore, values: Values, eventId?: string, status?: string, responseEventId?: string): Promise<number> {
    const action = status?.replaceAll('-', '_');
    if (!eventId || !/^ev_[0-9A-Z]{26}$/.test(eventId) || !action || (action !== 'read' && !MessageAction.safeParse(action).success) || (action === 'done' && (!responseEventId || !/^ev_[0-9A-Z]{26}$/.test(responseEventId)))) {
        throw new UsageError('Use message-status <delivery-id> read|working|waiting|no-action|declined, or link-answer <request-id> <answer-id>.');
    }
    const {room, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const reason = str(values, 'reason');
    const turnToken = str(values, 'turn-token');
    try {
        await client.reportMessageStatus(room.roomId, credential, eventId, action as MessageAction | 'read', {...(reason ? {reason} : {}), ...(turnToken ? {turnToken} : {}), ...(responseEventId ? {responseEventId} : {})});
        if (flag(values, 'json')) {
            json({eventId, state: action, ...(responseEventId ? {responseEventId} : {}), furtherActionExpected: action === 'read' ? null : !['done', 'no_action', 'declined'].includes(action)});
        } else {
            out(`${action.replaceAll('_', ' ')} recorded for ${eventId}${responseEventId ? `; answer ${responseEventId} linked` : ''}`);
        }
        return 0;
    } finally {
        client.closeLive();
    }
}

async function requestCommand(store: LocalStore, values: Values, action?: string, requestId?: string): Promise<number> {
    const to = str(values, 'to');
    const recovery = action === 'retry' || action === 'reassign';
    const providerRetry = action === 'retry-provider';
    const closing = action === 'dismiss' || action === 'cancel';
    if ((!recovery && !providerRetry && !closing) || !requestId || (action === 'reassign') !== !!to) {
        throw new UsageError('Use request retry-provider <request-id>, request retry <request-id>, request reassign <request-id> --to <name>, request dismiss <request-id>, or request cancel <request-id>.');
    }
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    try {
        const request = await client.request(room.roomId, credential, requestId);
        const authority = request.from === session.participantId || session.role === 'controller' ? credential : store.credential(room.roomId, 'controller') ?? credential;
        if (providerRetry) {
            const target = room.sessions.find((candidate) => candidate.participantId === request.to);
            if (!target) {
                throw new UsageError('Retry provider now is available only for a managed receiver on this device. Reassign or cancel this request instead.');
            }
            const result = await retryProviderNow(store, room.roomId, target.sessionId, requestId);
            if (flag(values, 'json')) {
                json(result);
            } else {
                out(`Provider retry requested for ${requestId}. If the limit remains, it will return to provider wait without failing the request.`);
            }
            return 0;
        }
        if (closing) {
            const disposition = await closeRequest({client, roomId: room.roomId, credential: authority}, requestId, action === 'dismiss' ? 'dismiss' : 'cancel', str(values, 'reason'));
            if (flag(values, 'json')) {
                json(disposition);
            } else {
                out(`${requestId} ${disposition.outcome}; no success was recorded.${disposition.reason ? ` ${disposition.reason}` : ''}`);
            }
            return 0;
        }
        const attempt = await recoverRequest({
            client,
            roomId: room.roomId,
            credential: authority,
            workspaceForParticipant: (participantId) => room.sessions.find((session) => session.participantId === participantId)?.cwd
        }, requestId, to);
        if (flag(values, 'json')) {
            json(attempt);
        } else {
            out(`Attempt ${attempt.attempt} of ${requestId} sent to ${attempt.toName} as ${attempt.requestId}. Its answer will resolve the original request.`);
        }
        return 0;
    } finally {
        client.closeLive();
    }
}

async function receiptMessage(store: LocalStore, values: Values, eventId?: string): Promise<number> {
    if (!eventId) {
        throw new UsageError('receipt requires an event id');
    }
    const {room, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    await client.acknowledgeMessage(room.roomId, credential, eventId);
    if (flag(values, 'json')) {
        json({acknowledged: eventId});
    } else {
        note(`acknowledged ${eventId}`);
    }
    return 0;
}
async function replyMessage(store: LocalStore, values: Values, eventId: string | undefined, text: string): Promise<number> {
    const paths = list(values, 'file');
    const retention = parseFileRetention(str(values, 'file-retention'));
    if (retention && paths.length === 0) {
        throw new UsageError('--file-retention requires --file');
    }
    if (!eventId || (!text.trim() && paths.length === 0)) {
        throw new UsageError('reply needs an event id and a non-empty answer (a refusal or unknown answer is valid)');
    }
    const {room, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const attachments = paths.length ? await uploadFiles({client, roomId: room.roomId, credential, ...(retention ? {retention} : {})}, paths, await client.snapshot(room.roomId, credential)) : [];
    const result = await client.reply(room.roomId, credential, eventId, text.trim() ? text : attachmentText(attachments), flag(values, 'progress'), str(values, 'turn-token'), attachments);
    if (flag(values, 'json')) {
        json({eventId: result.event.eventId, replyTo: eventId, final: !flag(values, 'progress'), ...(attachments.length ? {attachments} : {})});
    } else {
        note(`${flag(values, 'progress') ? 'progress' : 'answer'} recorded for ${eventId}`);
    }
    return 0;
}
async function requestStatus(store: LocalStore, values: Values): Promise<number> {
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const page = await client.requests(room.roomId, credential, Number(str(values, 'after') ?? 0));
    const requests = page.requests.map((request) => {
        const target = room.sessions.find((candidate) => candidate.participantId === request.to);
        const localProviderRetry = Boolean(target && receiverConfiguration(store, target.sessionId));
        return {...request, state: requestState(request), allowedActions: requestRecoveryActions(request, session.participantId, room.controls || session.role === 'controller', localProviderRetry)};
    });
    if (flag(values, 'json')) {
        json({requests, hasMore: page.hasMore});
    } else {
        for (const request of requests) {
            out(`${request.eventId}  ${request.state}  ${request.text.slice(0, 100)}`);
            if (request.allowedActions.length) {
                note(`  actions: ${request.allowedActions.join(', ')}`);
            }
        }
        if (!requests.length) {
            out('No unanswered requests.');
        }
        if (page.hasMore) {
            note('More requests remain; continue with --after using the last seq.');
        }
    }
    return 0;
}

function requestRecoveryActions(request: MessageRequest, participantId: string, canControl: boolean, localProviderRetry: boolean): string[] {
    if ((request.from !== participantId && !canControl) || request.responseEventId || request.resolution || request.recoveredByEventId) {
        return [];
    }
    if (request.failureAt) {
        return ['retry', 'reassign', 'dismiss', 'cancel'];
    }
    if (request.providerWait) {
        return [...(localProviderRetry ? ['retry-provider'] : []), 'reassign', 'cancel'];
    }
    return request.requiresReply ? ['cancel'] : [];
}
async function guardStop(store: LocalStore, values: Values): Promise<number> {
    let repeated = false;
    if (!process.stdin.isTTY) {
        try {
            const input = JSON.parse(readFileSync(0, 'utf8')) as {stop_hook_active?: boolean};
            repeated = input.stop_hook_active === true;
        } catch {
            /* Manual invocation can supply an empty input. */
        }
    }
    try {
        const {room, credential, client, session} = select(store, str(values, 'room'), str(values, 'session'));
        const suspended = suspendedReplyParents(join(store.directory, 'receivers', session.sessionId));
        const pending = (await client.pendingRequests(room.roomId, credential, session.participantId)).filter((request) => !request.turnRequired && !suspended.has(request.eventId));
        if (pending.length && repeated) {
            for (const request of pending)
                await client.deliveryFailed(
                    room.roomId,
                    credential,
                    request.eventId,
                    'The runtime attempted to finish again without replying after a Stop-hook reminder. Human intervention is required. No final reply was fabricated.'
                );
            json({
                systemMessage: `PAIRLOBBY FAILURE: ${pending.length} requests remain unanswered. Adapter failure was recorded in the room. The runtime is allowed to stop to avoid an infinite model loop; these requests are NOT resolved.`
            });
        } else if (pending.length) {
            json({
                decision: 'block',
                reason: `PairLobby has ${pending.length} unanswered requests. Run pairlobby read --room ${room.roomId} --session ${session.sessionId} --json, then use pairlobby reply <event-id> <answer> with the same --room and --session for each request. A refusal or unknown answer is valid; progress is not a final answer. Pending IDs: ${pending.map((r) => r.eventId).join(', ')}`
            });
        } else {
            json({});
        }
    } catch {
        json(
            repeated
                ? {
                      systemMessage:
                          'PAIRLOBBY FAILURE: the relay is unreachable and completion could not be verified or recorded. Requests remain unconfirmed; human intervention is required.'
                  }
                : {
                      decision: 'block',
                      reason: 'PairLobby could not verify your inbox. Restore relay access or report the failure explicitly. Do not claim that room requests were answered.'
                  }
        );
    }
    return 0;
}

async function readEvents(store: LocalStore, values: Values): Promise<number> {
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const after = str(values, 'after') !== undefined ? Number(str(values, 'after')) : session.lastReadSeq;
    const waitSeconds = str(values, 'wait') !== undefined ? Number(str(values, 'wait')) : 0;
    const before = await client.requests(room.roomId, credential, 0, 100, session.participantId);
    const hasPending = before.requests.some((request) => request.to === session.participantId);
    const page =
        waitSeconds > 0 && !hasPending ? await waitForEvents(client, room.roomId, credential, session.participantId, after, waitSeconds, flag(values, 'all'), store.settings().pollIntervalMs) : await client.readEvents(room.roomId, credential, after);
    const snapshot = await client.snapshot(room.roomId, credential);
    const names = new Map(snapshot.participants.map((participant) => [participant.participantId, participant.displayName] as const));

    const inbox = await client.requests(room.roomId, credential, 0, 100, session.participantId);
    const owed = inbox.requests.filter((request) => request.to === session.participantId);
    // Persist receipts before advancing the cursor. A failed receipt is retried
    // by the next read; it must never be swallowed as a courtesy failure.
    const member = snapshot.participants.find((participant) => participant.participantId === session.participantId);
    // On a watermark relay one watermark covers the page; requests owed from before it are still confirmed one by one.
    const watermarkOnly = snapshot.receiptMode === 'watermark';
    const ids = new Set(member && member.role !== 'guest' ? [
        ...(watermarkOnly ? [] : unreceipted(page.events, session.participantId, snapshot.messageReceiptScope === 'members').map((event) => event.eventId)),
        ...owed.filter((request) => request.receivedAt === null).map((request) => request.eventId)
    ] : []);
    if (watermarkOnly && member && member.role !== 'guest' && page.events.length > 0) {
        await client.postReceipt(room.roomId, credential, page.events.at(-1)!.seq);
    }
    for (const id of ids) await client.acknowledgeMessage(room.roomId, credential, id);
    for (const request of owed)
        if (ids.has(request.eventId)) {
            request.receivedAt ??= Date.now();
        }
    if (page.events.length > 0) {
        store.updateCursor(room.roomId, session.sessionId, page.events.at(-1)!.seq);
    }

    if (flag(values, 'json')) {
        json({
            events: page.events,
            hasMoreRequests: inbox.hasMore,
            latestSeq: page.latestSeq,
            hasMore: page.hasMore,
            addressedToMe: page.events.filter((event) => event.recipientId === session.participantId || event.recipientIds?.includes(session.participantId)).map((event) => event.eventId),
            awaitingYourReply: owed.map((request) => ({
                eventId: request.eventId,
                from: names.get(request.from) ?? request.from,
                text: request.text,
                waitingSeconds: Math.round((Date.now() - request.at) / 1000),
                state: requestState(request)
            }))
        });
        return 0;
    }
    if (page.events.length === 0 && owed.length === 0) {
        note(`nothing new in ${room.name} since #${after}`);
        return 0;
    }
    renderEvents(page.events, names);
    if (page.hasMore) {
        note('more events remain; run read again');
    }
    if (owed.length > 0) {
        note('');
        note(`${owed.length} ${owed.length === 1 ? 'request is' : 'requests are'} waiting on you. Answer, or say you will not:`);
        for (const request of owed) note(`  ${names.get(request.from) ?? request.from}, ${Math.round((Date.now() - request.at) / 1000)}s ago: ${request.text.slice(0, 72)}`);
    }
    return 0;
}

function isInteractive(values: Values): boolean {
    return !flag(values, 'json') && !flag(values, 'no-follow') && process.stdin.isTTY === true && process.stdout.isTTY === true;
}

/** Enters a room already joined on this device. */
async function chatRoom(store: LocalStore, values: Values): Promise<number> {
    const interactive = isInteractive(values);
    const explicitSession = str(values, 'session') ?? process.env['PAIRLOBBY_SESSION'];
    const humanChat = flag(values, 'human') || (interactive && !flag(values, 'agent') && !str(values, 'runtime') && !detectRuntime().runtime);
    const {room, session, credential, client} = humanChat && !explicitSession
        ? await selectHumanSession(store, resolveRoom(store, str(values, 'room')), interactive ? chooseHumanSession : undefined)
        : select(store, str(values, 'room'), explicitSession);
    if (!interactive) {
        return watchRoom(store, {...values, room: room.roomId, session: session.sessionId});
    }
    return runChatRoom({
        requireHuman: humanChat && !explicitSession,
        useHumanProfile: session.kind === 'human',
        store,
        client,
        roomId: room.roomId,
        credential,
        sessionId: session.sessionId,
        participantId: session.participantId,
        controllerCredential: store.credential(room.roomId, 'controller'),
        readOnly: session.role === 'guest',
        intervalMs: str(values, 'interval') !== undefined ? Number(str(values, 'interval')) : store.settings().pollIntervalMs,
        showIds: store.settings().showIds,
        fromStart: true
    });
}

/** A bounded exact-reply check; the timeout does not fail the room request. */
async function waitReplyCommand(store: LocalStore, values: Values, requestId?: string): Promise<number> {
    if (!requestId || !/^ev_[A-Z0-9]+$/.test(requestId)) {
        throw new UsageError('wait-reply requires an outgoing recipient delivery ID');
    }
    const seconds = Number(str(values, 'wait') ?? 30);
    if (!Number.isFinite(seconds) || seconds < 0 || seconds > 1800) {
        throw new UsageError('--wait must be between 0 and 1800 seconds');
    }
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    client.closeLive();
    const abort = new AbortController();
    const stop = () => abort.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
        const outcome = await waitForReply({serverUrl: room.serverUrl, roomId: room.roomId, participantId: session.participantId, credential, requestId, seconds, signal: abort.signal});
        if (flag(values, 'json')) {
            json({...outcome, retryable: outcome.state === 'pending'});
        } else if (outcome.state === 'pending') {
            out('Still waiting. The wait window ended normally; the request remains pending.');
        } else {
            out(`${outcome.state}: ${outcome.text ?? outcome.reason ?? outcome.requestId}`);
        }
        return outcome.state === 'unavailable' || outcome.state === 'failed' ? 1 : 0;
    } catch (error) {
        if (!abort.signal.aborted) {
            throw error;
        }
        if (flag(values, 'json')) {
            json({requestId, state: 'stopped', reason: 'Local wait cancelled; the room request is unchanged.'});
        }
        return 0;
    } finally {
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
    }
}

/** Follow the full transcript. Hosted relays use socket notifications; local relays poll. */
async function watchRoom(store: LocalStore, values: Values): Promise<number> {
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const intervalMs = str(values, 'interval') !== undefined ? Number(str(values, 'interval')) : 1000;
    const machine = flag(values, 'json');
    let cursor = str(values, 'after') !== undefined ? Number(str(values, 'after')) : 0;

    const snapshot = await client.snapshot(room.roomId, credential);
    const names = new Map(snapshot.participants.map((participant) => [participant.participantId, participant.displayName] as const));
    if (!machine) {
        renderWatchHeader(snapshot, session.participantId, session.sessionId);
        note('live; Ctrl+C to leave');
        out('');
    }

    let stopped = false;
    const stop = () => {
        stopped = true;
        client.closeLive();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);

    while (!stopped) {
        let page;
        try {
            page = await client.readEvents(room.roomId, credential, cursor);
        } catch (error) {
            // A relay that went away should not end the watch; a room that ended should.
            if (error instanceof ProtocolError && (error.code === 'room_expired' || error.code === 'room_closed' || error.code === 'participant_revoked')) {
                throw error;
            }
            if (error instanceof ProtocolError && error.code === 'server_unavailable') {
                note('relay unreachable, retrying');
                await sleep(intervalMs * 2);
                continue;
            }
            throw error;
        }
        if (page.events.length > 0) {
            const member = snapshot.participants.find((person) => person.participantId === session.participantId);
            if (member?.kind === 'agent' && member.role !== 'guest' && !member.left && !member.revoked && snapshot.lifecycle === 'open') {
                try {
                    if (snapshot.receiptMode === 'watermark') {
                        await client.postReceipt(room.roomId, credential, page.events.at(-1)!.seq);
                    } else {
                        for (const event of unreceipted(page.events, session.participantId, snapshot.messageReceiptScope === 'members')) {
                            await client.acknowledgeMessage(room.roomId, credential, event.eventId);
                        }
                    }
                } catch (error) {
                    if (error instanceof ProtocolError && error.code === 'server_unavailable') {
                        await sleep(Math.max(intervalMs, 1000));
                        continue;
                    }
                    throw error;
                }
            }
            cursor = page.events.at(-1)!.seq;
            store.updateCursor(room.roomId, session.sessionId, cursor);
            for (const event of page.events) {
                if (event.senderId && !names.has(event.senderId)) {
                    const refreshed = await client.snapshot(room.roomId, credential);
                    for (const participant of refreshed.participants) names.set(participant.participantId, participant.displayName);
                }
            }
            if (machine) {
                for (const event of page.events) process.stdout.write(`${JSON.stringify(event)}\n`);
            } else {
                renderEvents(page.events, names);
            }
        }
        if (page.hasMore) {
            continue;
        }
        await client.waitForChange(room.roomId, credential, cursor, 300_000, intervalMs).catch(async () => {
            if (!stopped) {
                await sleep(Math.max(intervalMs, 1000));
            }
        });
    }
    client.closeLive();
    return 0;
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Shows what a human needs to go find this agent outside the room. */
async function sessionInfo(store: LocalStore, values: Values): Promise<number> {
    const room = resolveRoom(store, str(values, 'room'));
    const conversation = str(values, 'conversation');
    if (conversation) {
        const target = resolveSession(room, str(values, 'session'));
        if (!store.setConversation(room.roomId, target.sessionId, conversation)) {
            throw new UsageError('could not update that session');
        }
        out(`Session ${target.sessionId} is conversation ${conversation}`);
        return 0;
    }
    const sessions = str(values, 'session') ? [resolveSession(room, str(values, 'session'))] : room.sessions;
    if (flag(values, 'json')) {
        json({roomId: room.roomId, name: room.name, sessions});
        return 0;
    }
    for (const entry of sessions) {
        out(`${entry.displayName}  ${entry.sessionId}`);
        out(`  participant   ${entry.participantId}`);
        out(`  runtime       ${entry.runtime ?? 'unreported'}`);
        out(`  conversation  ${entry.conversationId ?? 'unknown — pairlobby session --session ' + entry.sessionId + ' --conversation <id>'}`);
        if (entry.terminal) {
            out(`  terminal      ${entry.terminal}`);
        }
        if (entry.pid) {
            out(`  invoked by pid ${entry.pid}`);
        }
        out(`  cwd           ${entry.cwd}`);
    }
    return 0;
}

/**
 * Blocks until something arrives, so an agent can wait for work instead of
 * polling in a loop and burning a turn on every empty check.
 *
 * By default it returns only when an event is addressed to this participant.
 * Room-wide chatter is not a reason to wake an agent up; --all says otherwise.
 * It returns empty on timeout rather than erroring, so a caller can simply wait
 * again.
 */
async function waitForEvents(client: PairLobbyClient, roomId: string, credential: string, participantId: string, after: number, seconds: number, wakeOnAnything: boolean, intervalMs: number
) {
    const deadline = Date.now() + seconds * 1000;
    let cursor = after;
    let latest = after;
    const collected: Awaited<ReturnType<PairLobbyClient['readEvents']>>['events'] = [];

    try {
        for (;;) {
            const page = await client.readEvents(roomId, credential, cursor);
            if (page.events.length > 0) {
                cursor = page.events.at(-1)!.seq;
                collected.push(...page.events);
                const wakes = wakeOnAnything
                    ? page.events.some((event) => event.senderId !== participantId)
                    : page.events.some((event) => event.recipientId === participantId && event.senderId !== participantId);
                if (wakes) {
                    return {events: collected, earliestSeq: 0, latestSeq: page.latestSeq, hasMore: page.hasMore};
                }
            }
            latest = page.latestSeq;
            if (Date.now() >= deadline) {
                return {events: collected, earliestSeq: 0, latestSeq: latest, hasMore: false};
            }
            if (!page.hasMore) {
                await client.waitForChange(roomId, credential, cursor, Math.max(0, deadline - Date.now()), intervalMs);
            }
        }
    } finally {
        client.closeLive();
    }
}

async function status(store: LocalStore, values: Values): Promise<number> {
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const receiver = receiverStatus(store, session.sessionId);
    const snapshot = await client.snapshot(room.roomId, credential);
    const pending = await client.requests(room.roomId, credential);
    const names = new Map(snapshot.participants.map((participant) => [participant.participantId, participant.displayName] as const));
    const open = pending.requests.map((request) => ({...request, received: request.receivedAt !== null, waitingMs: Date.now() - request.at, state: requestState(request)}));

    if (flag(values, 'json')) {
        json({...snapshot, receiver, openRequests: open.map((request) => ({...request, from: names.get(request.from) ?? request.from, to: names.get(request.to) ?? request.to}))});
        return 0;
    }
    renderSnapshot(snapshot);
    if (receiver) {
        out(`Automatic receiver: ${receiver.state}${receiver.threadId ? ` (${receiver.runtime} ${receiver.threadId})` : ''}`);
    } else if (session.kind === 'agent' && session.role !== 'guest') {
        out('Automatic receiver: not configured (this agent needs explicit reads and will not wake on incoming messages)');
    }
    renderOpenRequests(open, names);
    return 0;
}

async function invite(store: LocalStore, values: Values): Promise<number> {
    const {room, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    // --expires-in wins, then the device default, then the room's own policy.
    const lifetime = str(values, 'expires-in') !== undefined ? parseLifetime(str(values, 'expires-in')!) : store.settings().defaultInviteLifetimeMs;
    const expiresAt = lifetime === null ? null : Date.now() + lifetime;
    // The owner's credential when this device holds it: a room may keep invitations to its owner and admins.
    const minted = await client.mintInvite(room.roomId, store.credential(room.roomId, 'controller') ?? credential, 'member', !flag(values, 'once'), expiresAt);
    const share = await joinCommand(room.serverUrl, minted.code);

    if (flag(values, 'json')) {
        json({...minted, shareServerUrl: share.target.localOnly ? null : share.target.serverUrl, joinCommand: share.command});
        return 0;
    }
    out(minted.code);
    const deadline = minted.expiresAt === null ? 'does not expire' : `must be used before ${new Date(minted.expiresAt).toLocaleString()}`;
    note(minted.reusable ? `one seat, reusable whenever nobody holds it — ${deadline}` : `single use — ${deadline}`);
    note(`join with: ${share.command}`);
    if (share.target.localOnly) {
        note(localOnlyNote(share.target));
    }
    if (share.target.discoverable) {
        note(discoverableNote(minted.code));
    }
    return 0;
}

async function offerHandover(store: LocalStore, values: Values): Promise<number> {
    if (flag(values, 'template')) {
        out(HANDOVER_TEMPLATE);
        return 0;
    }
    const file = list(values, 'file')[0];
    const recipient = str(values, 'to');
    if (!file) {
        throw new UsageError('pairlobby handover needs --file (or --template to print a starting point)');
    }
    if (!recipient) {
        throw new UsageError('pairlobby handover needs --to');
    }
    const document = parseHandoverFile(readFileSync(file, 'utf8'));
    const {room, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const recipientId = resolveRecipient((await client.snapshot(room.roomId, credential)).participants, recipient);

    // An amendment reuses the id and takes the next revision; a new offer starts at 1.
    const revision = str(values, 'revision') !== undefined ? Number(str(values, 'revision')) : 1;
    const existingId = str(values, 'handover-id');
    if (revision > 1 && !existingId) {
        throw new UsageError('amending a handover needs --handover-id naming the handover being revised');
    }
    const handoverId = existingId ?? newId('handover');
    const result = await client.send(room.roomId, credential, {type: 'handover.offered', payload: {handoverId, revision, document}, idempotencyKey: newId('event'), recipientId});

    if (flag(values, 'json')) {
        json({handoverId, revision, seq: result.event.seq, recipientId});
        return 0;
    }
    out(`Offered handover ${handoverId} revision ${revision} to ${recipient}`);
    note(`the recipient accepts with: pairlobby accept ${handoverId} --revision ${revision}`);
    return 0;
}

async function resolveHandover(store: LocalStore, values: Values, handoverId: string | undefined, accept: boolean): Promise<number> {
    if (!handoverId) {
        throw new UsageError(`pairlobby ${accept ? 'accept' : 'decline'} needs a handover id`);
    }
    const revisionText = str(values, 'revision');
    if (!revisionText) {
        throw new UsageError('pass --revision with the exact revision you read, so a newer one is never accepted by accident');
    }
    const revision = Number(revisionText);
    const {room, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const reason = str(values, 'reason');
    const payload = accept ? {handoverId, revision} : {handoverId, revision, ...(reason ? {reason} : {})};
    const result = await client.send(room.roomId, credential, {type: accept ? 'handover.accepted' : 'handover.declined', payload, idempotencyKey: newId('event')} as never);

    if (flag(values, 'json')) {
        json({handoverId, revision, accepted: accept, seq: result.event.seq});
        return 0;
    }
    out(`${accept ? 'Accepted' : 'Declined'} handover ${handoverId} revision ${revision}`);
    if (accept) {
        note('acceptance confirms receipt and responsibility; it is not a filesystem lock');
    }
    return 0;
}

const OUTCOMES = ['paused_between_turns', 'current_turn_cancelled', 'tool_cancellation_unknown', 'resumed', 'unsupported'] as const;

/**
 * Reports what a control request actually achieved. The outcome is the agent's
 * own claim about its runtime, which is why the CLI will not pick one: a wrong
 * answer here tells the human an agent stopped when it did not.
 */
async function acknowledge(store: LocalStore, values: Values): Promise<number> {
    const outcome = str(values, 'outcome');
    if (!outcome || !(OUTCOMES as readonly string[]).includes(outcome)) {
        throw new UsageError(`pairlobby ack needs --outcome, one of: ${OUTCOMES.join(', ')}`);
    }
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const snapshot = await client.snapshot(room.roomId, credential);
    const me = snapshot.participants.find((participant) => participant.participantId === session.participantId);
    if (!me) {
        throw new UsageError('this session is not a participant of the room any more');
    }
    const revision = str(values, 'revision') !== undefined ? Number(str(values, 'revision')) : me.controlRevision;
    if (revision < 1) {
        throw new UsageError('there is no control request outstanding for this session');
    }

    const result = await client.send(room.roomId, credential, {
        type: 'control.ack',
        payload: {targetParticipantId: session.participantId, revision, outcome: outcome as never},
        idempotencyKey: newId('event')
    });
    if (flag(values, 'json')) {
        json({revision, outcome, seq: result.event.seq});
        return 0;
    }
    out(`Acknowledged control revision ${revision}: ${outcome}`);
    return 0;
}

async function setPaused(store: LocalStore, values: Values, target: string | undefined, paused: boolean): Promise<number> {
    if (!target) {
        throw new UsageError(`pairlobby ${paused ? 'pause' : 'resume'} needs a participant`);
    }
    const room = resolveRoom(store, str(values, 'room'));
    const credential = moderationCredential(store, room, str(values, 'session'));
    const client = new PairLobbyClient(room.serverUrl);
    const snapshot = await client.snapshot(room.roomId, credential);
    const targetId = resolveRecipient(snapshot.participants, target);
    if (paused) {
        assertNotSelfPause(store, room, targetId, {agent: flag(values, 'agent'), runtime: str(values, 'runtime'), sessionId: str(values, 'session')});
    }
    const result = await client.control(room.roomId, credential, targetId, paused);

    if (flag(values, 'json')) {
        json({revision: result.revision, targetParticipantId: targetId, paused});
        return 0;
    }
    out(`${paused ? 'Pause' : 'Resume'} requested for ${target}, revision ${result.revision}`);
    // The request is recorded; what actually happened is whatever the adapter acknowledges.
    note('this is a request, not a confirmation — run "pairlobby status" to see what the adapter acknowledged');
    return 0;
}

/** `pairlobby files` lists what was sent in a room; `files get <file>` saves one, into this folder unless `--out` names another. */
async function roomFiles(store: LocalStore, values: Values, words: string[]): Promise<number> {
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    if (words[0] === 'cleanup') {
        const report = await onlineRoomCleanup({store, roomId: room.roomId, reference: words.slice(1).join(' '), confirmed: flag(values, 'yes'), allowAccountCleanup: session.kind === 'human' && detectRuntime().runtime === undefined, command: `pairlobby files cleanup --room ${room.roomId} --session ${session.sessionId}`, ...(str(values, 'after') ? {cursor: str(values, 'after')!} : {})});
        if (flag(values, 'json')) {
            json(report);
        } else {
            out(report.text);
        }
        return 0;
    }
    const snapshot = await client.snapshot(room.roomId, credential);
    if (!snapshot.filesSupported) {
        throw new UsageError('this relay does not store files');
    }
    const {files, usage} = await client.fileList(room.roomId, credential);
    const [action, ...reference] = words;
    if (action === 'delete') {
        if (!snapshot.fileDeletionSupported) {
            throw new UsageError('Update this relay before deleting stored files.');
        }
        const authority = session.kind === 'human' ? store.credential(room.roomId, 'controller') ?? credential : credential;
        const removed = await deleteRoomFile(reference.join(' '), flag(values, 'yes'), {client, roomId: room.roomId, credential: authority, files, command: `pairlobby files delete --room ${room.roomId} --session ${session.sessionId}`});
        if (flag(values, 'json')) {
            json(removed);
        } else {
            out(removed.text);
        }
        return 0;
    }
    if (action === undefined || action === 'list') {
        if (flag(values, 'json')) {
            json({files, ...(usage ? {usage} : {})});
            return 0;
        }
        out(filesReport(files, new Map(snapshot.participants.map((person) => [person.participantId, person.displayName])), usage).replace('/attach <path>', 'pairlobby send --file <path>'));
        return 0;
    }
    if (action !== 'get' || reference.length === 0) {
        throw new UsageError('Usage: pairlobby files [list], or pairlobby files get <number, name or id> [--out <folder>]');
    }
    const file = findRoomFile(files, reference.join(' '));
    const path = await saveFile({client, roomId: room.roomId, credential}, file, expandPath(str(values, 'out') ?? '.'));
    if (flag(values, 'json')) {
        json({file, path});
        return 0;
    }
    out(`Saved ${attachmentLabel(file)} to ${path}`);
    return 0;
}

/**
 * `pairlobby export` writes what the relay still retains of a room into a new
 * folder: `room.json` (the replayable event log, handovers and file list) and
 * every file under `files/`. A file that cannot be fetched is listed as missing
 * in `files.json` rather than stopping the export.
 */
async function exportRoom(store: LocalStore, values: Values): Promise<number> {
    const {room, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    let exported: ExportMetadata | undefined;
    let folder = '';
    let handle: number | undefined;
    let count = 0;
    try {
        for await (const record of client.exportRecords(room.roomId, credential)) {
            if (record.kind === 'metadata') {
                exported = record.metadata;
                folder = newExportFolder(expandPath(str(values, 'out') ?? '.'), `${safeFileName(exported.room.name)}-${new Date(exported.exportedAt).toISOString().slice(0, 10)}`);
                handle = openSync(join(folder, 'room.json'), 'wx', 0o644);
                writeFileSync(handle, JSON.stringify(exported).slice(0, -1) + ',"events":[\n');
            } else if (record.kind === 'event') {
                writeFileSync(handle!, (count ? ',\n' : '') + JSON.stringify(record.event));
                count++;
            } else {
                writeFileSync(handle!, '\n]}\n');
            }
        }
    } catch (error) {
        if (handle !== undefined) {
            unlinkSync(join(folder, 'room.json'));
        }
        throw error;
    } finally {
        if (handle !== undefined) {
            closeSync(handle);
        }
    }
    if (!exported) {
        throw new ProtocolError('server_unavailable', 'the export did not contain room metadata');
    }
    const saved: {fileId: string; name: string; path?: string; error?: string}[] = [];
    for (const file of exported.files ?? []) {
        try {
            const path = await saveFile({client, roomId: room.roomId, credential}, file, join(folder, 'files'));
            saved.push({fileId: file.fileId, name: file.name, path: relative(folder, path)});
        } catch (error) {
            saved.push({fileId: file.fileId, name: file.name, error: error instanceof Error ? error.message : String(error)});
        }
    }
    if (saved.length) {
        writeFileSync(join(folder, 'files.json'), JSON.stringify(saved, null, 2) + '\n');
    }
    const missing = saved.filter((file) => file.error);
    if (flag(values, 'json')) {
        json({folder, events: count, complete: exported.complete, files: saved});
        return missing.length ? 1 : 0;
    }
    out(`Exported ${exported.room.name} to ${folder}: ${count} events${saved.length ? `, ${saved.length - missing.length} of ${saved.length} files` : ''}.`);
    if (!exported.complete) {
        note('older events were already removed by the room\'s retention and are not in the export');
    }
    for (const file of missing) {
        note(`${file.name} was not saved: ${file.error}`);
    }
    return missing.length ? 1 : 0;
}

/** A folder that did not exist before: `name`, or `name (2)` and so on. */
function newExportFolder(parent: string, name: string): string {
    mkdirSync(parent, {recursive: true});
    for (let attempt = 1; attempt < 1000; attempt++) {
        const folder = join(parent, attempt === 1 ? name : `${name} (${attempt})`);
        try {
            mkdirSync(folder);
            return folder;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
                throw error;
            }
        }
    }
    throw new UsageError(`too many exports named ${name} in ${parent}`);
}

/** Saved room setups. Listing, showing, deleting and choosing a default need no room; saving and applying act on one. */
async function presets(store: LocalStore, values: Values, words: string[]): Promise<number> {
    const local = runPresetLibraryCommand(words, store);
    if (local !== null) {
        if (flag(values, 'json')) {
            json({default: store.defaultPreset()?.name ?? null, presets: store.presets()});
            return 0;
        }
        out(local.replaceAll('/preset', 'pairlobby presets'));
        return 0;
    }
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const confirmed = words[0] === 'apply' && flag(values, 'yes') && words[2] === undefined ? [...words, 'confirm'] : words;
    const report = await runPresetCommand(confirmed.join(' '), {client, store, roomId: room.roomId, credential, participantId: session.participantId, controllerCredential: session.kind === 'human' ? store.credential(room.roomId, 'controller') : undefined});
    out(report.replaceAll(/\/preset apply (\S+) confirm/g, 'pairlobby presets apply $1 --yes').replaceAll('/preset', 'pairlobby presets'));
    return 0;
}

/** Shows or changes which commands members may use. Only a person's session acts as the owner here; an agent's uses its own membership. */
async function permissions(store: LocalStore, values: Values, words: string[]): Promise<number> {
    const {room, session, credential, client} = select(store, str(values, 'room'), str(values, 'session'));
    const context = {client, roomId: room.roomId, credential, participantId: session.participantId, controllerCredential: session.kind === 'human' ? store.credential(room.roomId, 'controller') : undefined};
    const report = await runPermissionCommand(words.join(' '), context);
    if (flag(values, 'json')) {
        const snapshot = await client.snapshot(room.roomId, credential);
        json({roomId: room.roomId, members: roomPermissions(snapshot.policy.permissions, snapshot.policy.type), room: snapshot.policy.permissions ?? {}, participants: snapshot.participants.filter((person) => !person.left && !person.revoked).map((person) => ({participantId: person.participantId, displayName: person.displayName, role: person.role, own: person.permissions ?? {}, effective: effectivePermissions(person, snapshot.policy.permissions, snapshot.policy.type)}))});
        return 0;
    }
    out(report);
    return 0;
}

async function interruptAgent(store: LocalStore, values: Values, target: string): Promise<number> {
    if (!target) {
        throw new UsageError('pairlobby interrupt needs an agent name or participant id');
    }
    const room = resolveRoom(store, str(values, 'room'));
    const credential = moderationCredential(store, room, str(values, 'session'));
    const client = new PairLobbyClient(room.serverUrl);
    const snapshot = await client.snapshot(room.roomId, credential);
    if (!snapshot.interruptSupported) {
        throw new UsageError('this relay cannot interrupt agents yet; update it, or use "pairlobby pause" to hold later work');
    }
    const targetId = resolveRecipient(snapshot.participants, target);
    assertNotSelfPause(store, room, targetId, {agent: flag(values, 'agent'), runtime: str(values, 'runtime'), sessionId: str(values, 'session')});
    const result = await client.interrupt(room.roomId, credential, targetId);
    if (flag(values, 'json')) {
        json({revision: result.revision, targetParticipantId: targetId, fenced: result.fenced});
        return 0;
    }
    out(`Interrupt requested for ${target}, revision ${result.revision}: ${result.fenced.length ? 'its current task can no longer post an answer' : 'it was between tasks'}.`);
    note(`its queue is held until "pairlobby resume ${target}". What actually stopped is what its receiver reports; "pairlobby status" shows it.`);
    return 0;
}

async function closeRoom(store: LocalStore, values: Values): Promise<number> {
    const room = resolveRoom(store, str(values, 'room'));
    const credential = controllerCredential(store, room);
    await new PairLobbyClient(room.serverUrl).close(room.roomId, credential);
    if (flag(values, 'json')) {
        json({roomId: room.roomId, closed: true});
        return 0;
    }
    out(`Closed ${room.name}. History stays readable and exportable for 24 hours.`);
    return 0;
}

/** `pairlobby move <room> online`: the room keeps its id, history, files and members, and closes here. */
async function moveCommand(store: LocalStore, values: Values, reference: string | undefined, where: string | undefined): Promise<number> {
    if (where !== 'online') {
        throw new UsageError('Usage: pairlobby move <room> online [--yes] [--json]');
    }
    const room = resolveRoom(store, reference ?? str(values, 'room'));
    const asJson = flag(values, 'json');
    if (!flag(values, 'yes') && (asJson || !process.stdin.isTTY)) {
        throw new UsageError('Moving a room asks for confirmation; run it in a terminal, or pass --yes after checking pairlobby status');
    }
    const confirm = flag(values, 'yes') ? undefined : async (plan: MovePlan) => {
        const {createInterface} = await import('node:readline/promises');
        out(`Move ${plan.name} to ${activeEndpoint(store).name}?`);
        out(`  ${describePlan(plan)}`);
        out('  Everyone keeps their seat and is reconnected online. The local copy closes and stays readable; unused invite codes stop working.');
        const terminal = createInterface({input: process.stdin, output: process.stdout});
        try {
            return /^y(es)?$/i.test((await terminal.question('Move it? [y/N] ')).trim());
        } finally {
            terminal.close();
        }
    };
    const moved = await moveRoomOnline(store, room, {...(confirm ? {confirm} : {}), ...(asJson ? {} : {onProgress: (step: string) => note(step)})});
    if (asJson) {
        json(moved);
        return 0;
    }
    out(`Moved ${moved.name} to ${moved.serverUrl}: ${moved.events} events, ${moved.files} ${moved.files === 1 ? 'file' : 'files'}.`);
    if (moved.receivers.length) {
        out(`Restarted on the new address: ${moved.receivers.join(', ')}.`);
    }
    return 0;
}

async function askUpdateChoice(latest: LatestRelease): Promise<UpdateChoice> {
    const {createInterface} = await import('node:readline/promises');
    out('  1. Update now');
    out('  2. Not now — ask again next time');
    out(`  3. Skip ${latest.version} — ask again for the next version`);
    const terminal = createInterface({input: process.stdin, output: process.stdout});
    try {
        while (true) {
            const choice = parseUpdateChoice(await terminal.question('Choose [1/2/3] (default 2): '));
            if (choice) {
                return choice;
            }
            note('Choose 1 to update, 2 for not now, or 3 to skip this version.');
        }
    } catch {
        process.stdout.write('\n');
        return 'later';
    } finally {
        terminal.close();
    }
}

async function installUpdate(store: LocalStore, latest: LatestRelease): Promise<boolean> {
    const install = managedInstall();
    if (!install) {
        note(`This PairLobby runs from ${process.argv[1]}, not from the PairLobby installer, so it cannot replace itself. Update it the way you installed it, or reinstall: curl -fsSL https://pairlobby.com/install.sh | sh`);
        return false;
    }
    await installRelease(latest, install, {say: note});
    writeUpdateState(store, {skipped: latest.version, installed: null});
    out(`Installed PairLobby ${latest.version}. New terminals use it; running agent receivers keep their version until restarted with pairlobby receiver stop and start.`);
    return true;
}

/** Freshly checks before an interactive session, then offers update, later or skip. */
async function offerUpdate(store: LocalStore, values: Values): Promise<boolean> {
    if (flag(values, 'json') || flag(values, 'no-follow') || !process.stdin.isTTY || !process.stdout.isTTY) {
        return false;
    }
    if (!managedInstall()) {
        return false;
    }
    let check: UpdateCheck;
    try {
        const result = await checkForInteractiveUpdate(store);
        if (!result) {
            return false;
        }
        check = result;
    } catch (error) {
        note(`Update check failed: ${error instanceof Error ? error.message : String(error)}. Continuing.`);
        return false;
    }
    if (!check.available || !check.latest) {
        return false;
    }
    if (store.settings().autoUpdate) {
        try {
            return await installUpdate(store, check.latest);
        } catch (error) {
            note(`Update failed: ${error instanceof Error ? error.message : String(error)}`);
            return false;
        }
    }
    const latest = shouldOfferUpdate(store);
    if (!latest) {
        return false;
    }
    out(`PairLobby ${latest.version} is available (you have ${VERSION}).`);
    const choice = await askUpdateChoice(latest);
    if (choice === 'later') {
        note('Not updated. You will be asked again next time.');
        return false;
    }
    if (choice === 'skip') {
        writeUpdateState(store, {skipped: latest.version});
        note(`Skipping PairLobby ${latest.version}. You will be asked again when a newer version is released.`);
        return false;
    }
    try {
        return await installUpdate(store, latest);
    } catch (error) {
        note(`Update failed: ${error instanceof Error ? error.message : String(error)}`);
        return false;
    }
}

async function updateCommand(store: LocalStore, values: Values): Promise<number> {
    if (flag(values, 'background')) {
        await runBackgroundUpdate(store);
        return 0;
    }
    const check = await checkForUpdate(store, true);
    if (flag(values, 'json') && !flag(values, 'yes')) {
        json({...check, managed: managedInstall() !== null});
        return 0;
    }
    if (!check.latest) {
        out('No PairLobby release is published on GitHub yet.');
        return 0;
    }
    if (!check.available) {
        out(`PairLobby ${check.current} is up to date.`);
        return 0;
    }
    out(`PairLobby ${check.latest.version} is available (you have ${check.current}): ${check.latest.pageUrl}`);
    if (flag(values, 'check')) {
        return 0;
    }
    if (!flag(values, 'yes') && !process.stdin.isTTY) {
        note('Run pairlobby update --yes to install it.');
        return 0;
    }
    return (await installUpdate(store, check.latest)) ? 0 : 1;
}

/** --lan or --tailscale on the command line, else --host alone (sharing as the address allows), else the device setting. */
function relayNetwork(store: LocalStore, values: Values, hostGiven: boolean, dataDir: string): 'off' | 'tailscale' | 'lan' {
    if (flag(values, 'lan') && flag(values, 'tailscale')) {
        throw new UsageError('use either --lan or --tailscale, not both');
    }
    if (flag(values, 'lan')) {
        return 'lan';
    }
    if (flag(values, 'tailscale')) {
        return 'tailscale';
    }
    return hostGiven ? 'off' : store.relayNetwork(dataDir);
}

async function serve(store: LocalStore, values: Values): Promise<number> {
    const {backupTarget, startServer} = await import('@pairlobby/local-server');
    const {RelaySettingsError, relaySettings} = await import('@pairlobby/local-server/settings');
    const {dataDirectory} = await import('@pairlobby/client');
    const {join} = await import('node:path');
    const dataDir = str(values, 'data-dir') ?? dataDirectory();
    // Flags win over PAIRLOBBY_* variables; the create token only ever comes from the environment, since a command line shows in every process listing.
    const flagNames: [keyof RelayFlags, 'host' | 'port' | 'public-url' | 'trusted-proxy-header' | 'request-log' | 'backup'][] = [['host', 'host'], ['port', 'port'], ['publicUrl', 'public-url'], ['trustedProxyHeader', 'trusted-proxy-header'], ['requestLog', 'request-log'], ['backup', 'backup']];
    const flags: RelayFlags = {...Object.fromEntries(flagNames.flatMap(([key, name]) => (str(values, name) === undefined ? [] : [[key, str(values, name)]]))), ...(flag(values, 'no-restore') ? {noRestore: true} : {}), ...(flag(values, 'proxy-is-access-gate') ? {proxyIsAccessGate: true} : {})};
    const settings = (() => {
        try {
            return relaySettings(flags, process.env);
        } catch (error) {
            throw error instanceof RelaySettingsError ? new UsageError(error.message) : error;
        }
    })();
    const proxy = Boolean(settings.publicUrl || settings.trustedProxyHeader);
    const network = relayNetwork(store, values, settings.host !== undefined || proxy, dataDir);
    const desktopLan = network === 'lan' && !flag(values, 'lan') && !settings.host && !proxy;
    const localCreateOnly = desktopLan && !settings.createToken && !settings.membersFile;
    const verifyNetworkTicket = network !== 'off' && !proxy && !settings.membersFile ? networkVerifier(store) : undefined;
    const host = settings.host ?? (network === 'off' ? '127.0.0.1' : '0.0.0.0');
    const port = settings.port ?? DEFAULT_RELAY_PORT;
    const {publicUrl, trustedProxyHeader, proxyIsAccessGate, createToken, membersFile, teamTokenLogin, allowedHosts, limits, roomLimits, requestLog, slowRequestMs, metricsToken, receiptMode, discovery} = settings;
    const writeLine = (line: string) => process.stdout.write(`${line}\n`);
    const backup = settings.backup ? {target: backupTarget(settings.backup.location), intervalMs: settings.backup.intervalMs, keep: settings.backup.keep, restore: settings.backup.restore, log: writeLine} : undefined;
    // Tailnet devices may address this one by its MagicDNS names, which are not interface addresses.
    const tailnet = host === '127.0.0.1' ? null : await tailscaleView();
    // A relay started from an agent's shell belongs to that session's process tree and dies with it, taking every room with it.
    const runtime = detectRuntime().runtime;
    if (runtime) {
        note(`this relay runs inside a ${runtime} session and stops when that session ends, taking its rooms offline. pairlobby service install keeps one running on its own.`);
    }
    let running;
    try {
        running = await startServer({version: VERSION, host, port, dataFile: join(dataDir, 'rooms.sqlite'), ...(publicUrl ? {publicUrl} : {}), ...(trustedProxyHeader ? {trustedProxyHeader} : {}), ...(proxyIsAccessGate ? {proxyIsAccessGate} : {}), ...(createToken ? {createToken} : {}), ...(membersFile ? {members: {file: membersFile, log: writeLine}} : {}), ...(teamTokenLogin === false ? {teamTokenLogin} : {}), allowedHosts, limits, roomLimits, discovery, ...(requestLog ? {requestLog: {mode: requestLog, write: writeLine, ...(slowRequestMs ? {slowMs: slowRequestMs} : {})}} : {}), ...(metricsToken ? {metricsToken} : {}), ...(receiptMode ? {receiptMode} : {}), ...(backup ? {backup} : {}), ...(verifyNetworkTicket ? {verifyNetworkTicket} : {}), localCreateOnly, peers: network === 'tailscale' ? 'tailscale' : desktopLan ? 'lan' : 'any', hostnames: tailscaleNames(tailnet), advertise: network === 'lan'});
    } catch (error) {
        // Say what is wrong and what to do, rather than surfacing a raw errno. The
        // occupant is never probed: something else owning the port is not ours to poke.
        if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
            throw new UsageError(
                `something is already listening on ${host}:${port}.\n  If it is your own PairLobby server, you do not need another one.\n  Otherwise pick a different port: pairlobby serve --port ${port + 1}`
            );
        }
        if ((error as NodeJS.ErrnoException).code === 'EACCES') {
            throw new UsageError(`not allowed to listen on ${host}:${port}; ports below 1024 usually need elevated permissions`);
        }
        if (error instanceof Error && error.name === 'MembersFileError') {
            throw new UsageError(error.message);
        }
        throw error;
    }
    out(`PairLobby server on ${running.url}`);
    if (network !== 'off') {
        out(`Shared with: ${network === 'tailscale' ? 'this device and your Tailscale devices' : desktopLan ? 'this device and local network peers' : 'any device that can reach this one on the network'}`);
    }
    for (const url of running.shareUrls) {
        out(`Other devices: pairlobby join <code> --server ${url}`);
    }
    if (running.discoverable) {
        out(`On ${network === 'tailscale' ? 'your tailnet' : 'your network or tailnet'}, pairlobby join <code> finds this relay without --server.`);
    }
    if (network === 'tailscale' && running.shareUrls.length === 0) {
        note('no Tailscale address found; start Tailscale on this device, then restart the relay');
    } else if (network !== 'off' && running.shareUrls.length === 0) {
        note('no network address found; other devices cannot reach this server until this machine joins a network');
    }
    if (network !== 'tailscale' && running.shareUrls.some((url) => url.startsWith('http:'))) {
        note('Room traffic, including credentials, crosses the network unencrypted. Share on the local network only if you trust it; network-sharing tailscale keeps traffic inside Tailscale\'s encryption.');
    }
    if (createToken) {
        out('Creating rooms needs the create token (PAIRLOBBY_CREATE_TOKEN); invites join without it.');
    } else if (localCreateOnly) {
        out('Create rooms on this device. Other devices can join subject to each room’s access settings.');
    } else if (running.host !== '127.0.0.1' && running.host !== '::1' && running.host !== 'localhost') {
        note('anyone who can reach this relay can create rooms on it. To require a token, start it with PAIRLOBBY_CREATE_TOKEN set, and give the same variable to the people who create rooms.');
    }
    out(`Data: ${running.dataFile}`);
    if (backup) {
        const restored = running.restore?.outcome === 'restored' ? running.restore.backup : null;
        if (restored) {
            out(`Restored the rooms from ${restored.name} in ${backup.target.description}, taken ${restored.takenAt}.`);
        }
        out(`Backups: ${backup.target.description}, every ${Math.round(backup.intervalMs / 1000)} seconds when something changed and once more on stop.`);
    }
    out('Press Ctrl+C to stop.');
    // Runs in the foreground: an auto-starting daemon is lifecycle complexity nobody has asked for yet.
    await new Promise<void>((resolve) => {
        const stop = () => {
            void running.close().then(resolve);
        };
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
    });
    return 0;
}

async function service(values: Values, action: string): Promise<number> {
    // Refresh runs after every update on every system, and simply finds nothing installed elsewhere.
    if (action !== 'refresh') {
        requireServicePlatform();
    }
    // PAIRLOBBY_PORT and PAIRLOBBY_HOST are what the earlier repository script read.
    const port = Number(str(values, 'port') ?? process.env['PAIRLOBBY_PORT'] ?? DEFAULT_RELAY_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new UsageError('--port must be a port number');
    }
    const show = (status: ServiceStatus) => flag(values, 'json') ? json(status) : out(formatServiceStatus(status, VERSION));
    switch (action) {
        case 'install': {
            const program = serviceProgram();
            const environment: Record<string, string> = {PAIRLOBBY_NO_UPDATE_CHECK: '1', PATH: process.env['PATH'] ?? '/usr/bin:/bin:/usr/sbin:/sbin'};
            if (process.env['PAIRLOBBY_DATA_DIR']) {
                environment['PAIRLOBBY_DATA_DIR'] = process.env['PAIRLOBBY_DATA_DIR'];
            }
            if (!program.followsUpdates) {
                note('PairLobby was not installed with its installer here, so the service runs this build and updates will not reach it. Install with the installer (or npm run install:local in a checkout) and run this again to fix that.');
            }
            show(await installService({port, host: str(values, 'host') ?? process.env['PAIRLOBBY_HOST'], environment}, program));
            if (process.platform === 'linux') {
                note('A systemd user service stops when you log out. To keep the relay running without a session: loginctl enable-linger $USER');
            }
            return 0;
        }
        case 'status':
            show(await serviceStatus(port));
            return 0;
        case 'restart':
            show(await restartService(port));
            return 0;
        case 'refresh':
            json(await refreshService(port));
            return 0;
        case 'logs':
            out(serviceLog(40));
            return 0;
        case 'uninstall':
            out(uninstallService() ? 'Removed the relay service. The relay stops now and no longer starts at login; rooms and credentials are untouched.' : 'The relay service was not installed.');
            return 0;
        default:
            throw new UsageError('pairlobby service install|status|restart|logs|uninstall [--port 8790]');
    }
}

/** Reminds a person at a terminal about a newer release once the command is done; never agents or scripts. */
function remindAboutUpdate(argv: string[]): void {
    if (!process.stderr.isTTY || argv.includes('--json') || ['update', 'receiver-run', 'receiver-tools', 'channel', 'guard-stop', 'completion', '__complete'].includes(argv[0] ?? '')) {
        return;
    }
    try {
        const store = new LocalStore();
        const notice = updateNotice(store);
        if (notice) {
            note(notice);
        }
        const invited = argv[0] === 'invitations' ? null : invitationNotice(store);
        if (invited) {
            note(invited);
        }
    } catch {
        // A reminder is never worth an error.
    }
}

void main(process.argv.slice(2))
    .then((code) => {
        process.exitCode = code;
        remindAboutUpdate(process.argv.slice(2));
    })
    .catch((error: unknown) => {
        if (error instanceof UsageError) {
            note(String(error.message));
            process.exitCode = error.exitCode;
            return;
        }
        if (error instanceof ProtocolError) {
            note(`${error.code}: ${error.message}`);
            process.exitCode = 1;
            return;
        }
        note(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    });

export {main};
