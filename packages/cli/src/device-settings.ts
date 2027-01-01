//! This device's preferences: one definition per setting, shared by
//! `pairlobby settings <name> <value>` and the interactive `pairlobby settings` menu.

import type {LocalStore, Profile, Settings} from '@pairlobby/client';
import {ROOM_TYPES, ROOM_TYPE_SUMMARY} from '@pairlobby/protocol';

import {UsageError} from './context.js';
import type {PanelChoice, RoomPanelPage, RoomPanelRow} from './room-panel.js';
import {AUTO_CLOSE_CHOICES, AUTO_CLOSE_USAGE, applyAutoCloseToRooms, describeAutoClose, formatAutoClose, parseAutoClose, summarizeBulk} from './auto-close.js';
import {WhenError, formatDuration, parseDuration} from './when.js';
import {validateManagedDeadline} from './managed-deadline.js';
import {BUILT_IN_LABEL, activeEndpoint, builtInEndpoint, endpointByLabel, removeEndpoint, savedEndpoints, useEndpoint} from './endpoints.js';
import {detectRuntime} from './runtime-detect.js';
import {AGENT_REFUSAL} from './setup.js';
import {assertManualReceiveSettingChange, manualReceiveCaller} from './manual-receive.js';
import type {ManualReceiveCallerHints} from './manual-receive.js';
import {disableSync, enableSync, pushSettingsNote, syncStatus} from './settings-sync.js';

type SettingKind = 'boolean' | 'number' | 'duration' | 'managed-duration' | 'choice' | 'auto-close';

export type SettingDefinition = {
    field: keyof Settings;
    kind: SettingKind;
    label: string;
    section: string;
    help: string;
    choices?: PanelChoice[];
};

const ON_OFF: PanelChoice[] = [{label: 'On', value: 'true'}, {label: 'Off', value: 'false'}];

export const SETTING_KEYS: Record<string, SettingDefinition> = {
    'default-room-location': {field: 'defaultRoomLocation', kind: 'choice', label: 'Create rooms on', section: 'New rooms', help: 'local uses your relay, online uses your signed-in account. Override with create --local, --server or create online', choices: [{label: 'Local relay', value: 'local'}, {label: 'Online account', value: 'online'}]},
    'same-account-join': {field: 'sameAccountJoin', kind: 'boolean', label: 'Let my other devices join', section: 'New rooms', help: 'let the account that creates a private room find and join it from another device. Off requires an invite for new private rooms'},
    'default-room-type': {field: 'defaultRoomType', kind: 'choice', label: 'Room type', section: 'New rooms', help: 'who can find and join rooms you create when --type is absent: public, protected, private or personal (public and protected online rooms are listed for your team)', choices: ROOM_TYPES.map((type) => ({label: `${type[0]!.toUpperCase()}${type.slice(1)}: ${ROOM_TYPE_SUMMARY[type]}`, value: type}))},
    'default-reply-mode': {field: 'defaultTurnMode', kind: 'choice', label: 'Reply mode', section: 'New rooms', help: 'how agents answer in rooms you create: sequential or parallel', choices: [{label: 'Sequential — one agent answers at a time', value: 'sequential'}, {label: 'Parallel — different agents can work together', value: 'parallel'}]},
    'default-invites': {field: 'defaultInviteRole', kind: 'choice', label: 'Invitations', section: 'New rooms', help: 'what a plain /invite admits in rooms you create: member or visitor', choices: [{label: 'Members — invitees can send messages', value: 'member'}, {label: 'Read-only visitors — invitees can only read', value: 'guest'}]},
    'default-guest-access': {field: 'defaultGuestAccess', kind: 'choice', label: 'Visitor access (local rooms)', section: 'New rooms', help: 'whether anyone with a local room id may read it: invite-only or open', choices: [{label: 'Invite only — require an invitation', value: 'invite_only'}, {label: 'Anyone with the room ID may read as a visitor', value: 'open_to_guests'}]},
    'default-private-online': {field: 'defaultPrivateOnline', kind: 'boolean', label: 'Private online rooms', section: 'New rooms', help: 'restrict online rooms you create to allowed accounts (create online --public overrides)'},
    'auto-close': {field: 'defaultAutoClose', kind: 'auto-close', label: 'Auto-close discussions', section: 'New rooms', help: `when rooms you create close themselves: ${AUTO_CLOSE_USAGE}`, choices: AUTO_CLOSE_CHOICES},
    'default-expiry': {field: 'defaultRoomLifetimeMs', kind: 'duration', label: 'Room expiry', section: 'New rooms', help: 'how long a new room lives: never, or a duration like 24h'},
    'default-invite-expiry': {field: 'defaultInviteLifetimeMs', kind: 'duration', label: 'Invite expiry', section: 'New rooms', help: 'how long a new invite code lasts: never, or a duration like 10m'},
    'confirm-delete': {field: 'confirmDelete', kind: 'boolean', label: 'Confirm deletes', section: 'Terminal', help: 'ask before deleting a room, or removing one from this device'},
    'leave-occupied-rooms': {field: 'leaveOccupiedRooms', kind: 'boolean', label: 'Leave rooms others are in', section: 'Terminal', help: 'deleting a room you own while anyone else is still in it only removes it from your rooms; it carries on for them'},
    'delete-empty-rooms': {field: 'deleteEmptyRooms', kind: 'boolean', label: 'Delete rooms left empty', section: 'Terminal', help: 'deleting a room you own when no one else, person or agent, is in it deletes it for everyone with its history; off, it only leaves your rooms'},
    'show-ids': {field: 'showIds', kind: 'boolean', label: 'Show IDs', section: 'Terminal', help: 'print ids next to names in the live room'},
    'icons': {field: 'icons', kind: 'choice', label: 'Icons', section: 'Terminal', help: 'how the room list marks online, network and this-device rooms: auto, nerd, emoji or symbols', choices: [{label: 'Automatic — Nerd Font icons in Ghostty, WezTerm or iTerm2 with a Nerd Font, emoji elsewhere', value: 'auto'}, {label: 'Nerd Font — cloud, Wi-Fi and desktop icons; needs a Nerd Font', value: 'nerd'}, {label: 'Emoji — 🌐 📶 💻', value: 'emoji'}, {label: 'Symbols — ◎ ≈ ▪, in any terminal', value: 'symbols'}]},
    'poll-interval': {field: 'pollIntervalMs', kind: 'number', label: 'Poll interval (ms)', section: 'Terminal', help: 'milliseconds between live-room polls'},
    'update-check': {field: 'updateCheck', kind: 'boolean', label: 'Check for updates', section: 'Updates', help: 'check GitHub whenever an interactive room or chat opens; other commands check daily in the background'},
    'auto-update': {field: 'autoUpdate', kind: 'boolean', label: 'Install updates automatically', section: 'Updates', help: 'install new releases without asking at interactive startup or in the background (needs update-check)'},
    'managed-task-idle-timeout': {field: 'managedTaskIdleMs', kind: 'managed-duration', label: 'Managed task inactivity limit', section: 'Agents', help: 'stop a managed agent request after no runtime output for this duration (1s–24h)'},
    'managed-task-timeout': {field: 'managedTaskTimeoutMs', kind: 'managed-duration', label: 'Managed task absolute limit', section: 'Agents', help: 'stop a managed agent request after this total elapsed time even while active (1s–24h; at least the inactivity limit)'},
    'allow-manual-receive': {field: 'allowManualReceive', kind: 'boolean', label: 'Allow manual receiving', section: 'Agents', help: 'user permission to use --manual-receive on this device; off by default. Automatic receiving stays the default even when allowed'},
    'network-sharing': {field: 'relayNetwork', kind: 'choice', label: 'Share this device\'s relay', section: 'Network', help: 'share newly installed relays on the LAN by default. Choose off, tailscale or lan and restart the relay to apply', choices: [{label: 'Off — only this device', value: 'off'}, {label: 'Tailscale — your devices on your tailnet, encrypted', value: 'tailscale'}, {label: 'Local network — any device on this Wi-Fi or LAN, unencrypted', value: 'lan'}]},
    'network-rooms': {field: 'networkRooms', kind: 'boolean', label: 'Show rooms on my network', section: 'Network', help: 'list rooms open to the local network or tailnet beside your own; searches the network when the room list refreshes'},
};

/** Printed after network-sharing changes: a running relay keeps the setting it started with. */
export const NETWORK_SHARING_RESTART = 'restart the relay to apply this. Stop and rerun pairlobby serve, or use pairlobby service restart for a background relay';

export function parseBoolean(key: string, value: string): boolean {
    const normalized = value.trim().toLowerCase();
    if (['true', 'yes', 'on', '1'].includes(normalized)) {
        return true;
    }
    if (['false', 'no', 'off', '0'].includes(normalized)) {
        return false;
    }
    throw new UsageError(`${key} takes true or false, not "${value}"`);
}

export function parseLifetime(value: string): number | null {
    const normalized = value.trim().toLowerCase();
    if (['never', 'none', 'off', 'no', 'permanent', 'forever'].includes(normalized)) {
        return null;
    }
    try {
        return parseDuration(normalized);
    } catch (error) {
        throw new UsageError(error instanceof WhenError ? error.message : String(error));
    }
}

export function describeLifetime(ms: number | null): string {
    return ms === null ? 'never' : formatDuration(ms);
}

export function parseCount(key: string, value: string): number {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new UsageError(`${key} takes a positive number, not "${value}"`);
    }
    return parsed;
}

export function parseManagedDuration(key: string, value: string): number {
    let parsed: number;
    try {
        parsed = parseDuration(value.trim().toLowerCase());
    } catch (error) {
        throw new UsageError(error instanceof WhenError ? error.message : String(error));
    }
    try {
        validateManagedDeadline({idleMs: parsed, absoluteMs: parsed});
    } catch (error) {
        throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    return parsed;
}

export function validateManagedSettings(settings: Settings): void {
    try {
        validateManagedDeadline({idleMs: settings.managedTaskIdleMs, absoluteMs: settings.managedTaskTimeoutMs});
    } catch (error) {
        throw new UsageError(error instanceof Error ? error.message : String(error));
    }
}

/** Choice values accept their short names too: visitor or observer for guest, open for open_to_guests. */
const CHOICE_ALIASES: Record<string, string> = {visitor: 'guest', observer: 'guest', 'read-only': 'guest', open: 'open_to_guests', 'invite-only': 'invite_only'};

export function parseSettingValue(key: string, definition: SettingDefinition, value: string): Settings[keyof Settings] {
    switch (definition.kind) {
        case 'boolean':  return parseBoolean(key, value);
        case 'duration': return parseLifetime(value);
        case 'managed-duration': return parseManagedDuration(key, value);
        case 'number':   return parseCount(key, value);
        case 'auto-close': return formatAutoClose(parseAutoClose(value));
        case 'choice': {
            const normalized = value.trim().toLowerCase();
            const chosen = CHOICE_ALIASES[normalized] ?? normalized;
            if (!definition.choices!.some((choice) => choice.value === chosen)) {
                throw new UsageError(`${key} takes ${definition.choices!.map((choice) => choice.value).join(' or ')}, not "${value}"`);
            }
            return chosen as Settings[keyof Settings];
        }
    }
}

export function describeSettingValue(definition: SettingDefinition, value: Settings[keyof Settings]): string {
    if (definition.kind === 'duration') {
        return describeLifetime(value as number | null);
    }
    if (definition.kind === 'managed-duration') {
        return formatDuration(value as number);
    }
    if (definition.kind === 'choice') {
        return definition.choices!.find((choice) => choice.value === value)?.label.split(/ \u2014 |: /)[0] ?? String(value);
    }
    if (definition.kind === 'boolean') {
        return value ? 'On' : 'Off';
    }
    if (definition.kind === 'auto-close') {
        return describeAutoClose(parseAutoClose(String(value)));
    }
    return String(value);
}

type MenuState = {note: string};

/** The interactive menu: every setting grouped by section, each saved as soon as it is applied. */
export function deviceSettingsPage(store: LocalStore, state: MenuState = {note: ''}, callerHints: ManualReceiveCallerHints = {}): RoomPanelPage {
    const settings = store.settings();
    const profile = store.profile();
    const rows: RoomPanelRow[] = [
        {id: 'profile-name', label: 'Default name', value: profile.displayName ?? 'Not set — your account name is used', section: 'Profile', action: {kind: 'edit', initial: profile.displayName ?? '', hint: 'The name you join rooms with when you pass no --as. 1–64 characters; blank clears it.', save: async (value) => {
            const name = value.trim();
            if (name.length > 64 || /[\x00-\x1f\x7f]/.test(name)) {
                throw new Error('Use a name of 1–64 characters without control characters.');
            }
            // setProfile merges and drops undefined fields, so a blank name clears it.
            store.setProfile({displayName: name || undefined} as Profile);
            await pushSettingsNote(store);
        }}},
    ];
    for (const [key, definition] of Object.entries(SETTING_KEYS)) {
        const current = settings[definition.field];
        if (definition.field === 'allowManualReceive') {
            const caller = manualReceiveCaller(store, callerHints);
            if (caller.agent || !caller.interactive) {
                rows.push({id: key, label: definition.label, value: `${describeSettingValue(definition, current)} · user-only setting`, section: definition.section});
                continue;
            }
        }
        const choices = definition.kind === 'boolean' ? ON_OFF : definition.choices;
        const initial = definition.kind === 'duration' ? describeLifetime(current as number | null) : definition.kind === 'managed-duration' ? formatDuration(current as number) : String(current);
        rows.push({id: key, label: definition.label, value: describeSettingValue(definition, current), section: definition.section, action: {kind: 'edit', initial, ...(choices ? {choices} : {}), hint: `${definition.help} · shell: pairlobby settings ${key} <value>`, save: async (value) => {
            if (definition.field === 'allowManualReceive') {
                assertManualReceiveSettingChange(manualReceiveCaller(store, callerHints));
            }
            const parsed = parseSettingValue(key, definition, value);
            const next = {...store.settings(), [definition.field]: parsed};
            validateManagedSettings(next);
            store.setSettings({[definition.field]: parsed} as Partial<Settings>);
            await pushSettingsNote(store);
        }}});
    }
    const autoClose = parseAutoClose(settings.defaultAutoClose);
    rows.push({id: 'apply-auto-close', label: 'Apply auto-close to my rooms', value: state.note || 'Existing rooms you administer on this device', section: 'New rooms', action: {kind: 'command', confirm: `Set auto-close to "${describeAutoClose(autoClose).toLowerCase()}" on every room this device administers? Rooms already past that limit close immediately. Rooms it cannot reach or change are listed, not changed.`, run: async () => {
        state.note = summarizeBulk(await applyAutoCloseToRooms(store, autoClose));
    }}});
    rows.push(syncRow(store));
    rows.push(endpointRow(store));
    rows.push({id: 'reset', label: 'Reset all settings', value: 'Back to the built-in defaults', section: 'Reset', action: {kind: 'command', confirm: 'Reset every device setting to its default? Your profile name and saved service endpoints are kept.', run: async () => {
        store.resetSettings();
        await pushSettingsNote(store);
    }}});
    return {id: 'device-settings', title: 'PairLobby settings — this device', rows, note: 'Enter edits a setting and saves it immediately. Room-specific settings live in /settings inside a room.', reload: async () => deviceSettingsPage(store, state, callerHints)};
}

const SYNC_CHOICES: PanelChoice[] = [{label: 'On, taking the account\'s settings where they differ', value: 'account'}, {label: 'On, sending this device\'s settings to the account', value: 'device'}, {label: 'Off', value: 'off'}];

/** Newest wins once it is on; the choice only decides which side wins the first time. */
function syncRow(store: LocalStore): RoomPanelRow {
    const status = syncStatus(store);
    if (!status.loggedIn) {
        return {id: 'settings-sync', label: 'Sync with account', value: `Off · log in first: pairlobby login`, section: 'Network'};
    }
    const value = status.enabled ? `On · ${status.endpoint}${status.pending.length > 0 ? ` · ${status.pending.length} waiting to send` : ''}` : 'Off';
    return {id: 'settings-sync', label: 'Sync with account', value, section: 'Network', action: {kind: 'edit', initial: status.enabled ? 'account' : 'off', choices: SYNC_CHOICES, hint: 'Keeps these preferences the same on every device logged in to your account, and on the website\'s settings page. Device-only settings (network sharing, icons, updates, manual receiving) stay here. · shell: pairlobby settings sync on|off', save: async (choice) => {
        if (choice === 'off') {
            disableSync(store);
            return;
        }
        await enableSync(store, choice === 'device' ? 'device' : 'account');
    }}};
}

/** Read-only here: switching or forgetting an endpoint opens a page, and adding one needs `pairlobby setup <url>`, which checks the address first. */
function endpointRow(store: LocalStore): RoomPanelRow {
    const active = activeEndpoint(store);
    return {id: 'service-endpoint', label: 'Service endpoint', value: active.label === BUILT_IN_LABEL ? 'pairlobby.com' : `${active.name} (${active.label})`, section: 'Network', action: {kind: 'menu', load: async () => endpointsPage(store)}};
}

function endpointsPage(store: LocalStore): RoomPanelPage {
    const active = activeEndpoint(store);
    const refuse = () => {
        if (detectRuntime().runtime !== undefined) {
            throw new Error(AGENT_REFUSAL);
        }
    };
    const rows: RoomPanelRow[] = [builtInEndpoint(), ...Object.keys(savedEndpoints(store)).map((label) => endpointByLabel(store, label)!)].flatMap((endpoint) => [
        {id: `endpoint-use-${endpoint.label}`, label: endpoint.label, value: `${endpoint.origin}${endpoint.label === active.label ? '  (active)' : ''}`, section: 'Use', action: {kind: 'command' as const, confirm: `Use ${endpoint.name} (${endpoint.origin}) for login, online rooms and invitations on this device?`, run: async () => {
            refuse();
            useEndpoint(store, endpoint.label);
        }}},
        ...(endpoint.label === BUILT_IN_LABEL ? [] : [{id: `endpoint-remove-${endpoint.label}`, label: `Remove ${endpoint.label}`, value: 'Forget it and its saved login', section: 'Remove', action: {kind: 'command' as const, confirm: `Forget ${endpoint.origin} and its saved login on this device?`, run: async () => {
            refuse();
            removeEndpoint(store, endpoint.label);
        }}}]),
    ]);
    rows.push({id: 'endpoint-add', label: 'Add an endpoint', value: 'pairlobby setup <url> in a terminal', section: 'Add'});
    return {id: 'device-endpoints', title: 'Service endpoint', rows, note: 'Where login, online rooms and invitations go. Tokens stay with the endpoint that issued them.', reload: async () => endpointsPage(store)};
}
