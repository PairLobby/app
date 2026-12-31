import {platform} from 'node:os';

import {PairLobbyClient} from '@pairlobby/client';
import type {LocalStore, RoomEntry, SessionEntry} from '@pairlobby/client';
import {ProtocolError, roomType} from '@pairlobby/protocol';
import type {LocalRoom, ParticipantView, RoomSnapshot} from '@pairlobby/protocol';
import {lastMessage} from './find.js';
import {followMovedRoom} from './move-room.js';
import type {OnlineRoom} from './online.js';
import type {RoomListEntry} from './render.js';
import {receiverConfiguration, receiverStatus, stopReceiver} from './receiver.js';
import {modelId, savedSessionModel} from './model-metadata.js';
import {DEFAULT_RELAY_PORT, UsageError} from './context.js';
import {serviceCovers} from './relay-service.js';
import {isHostedUrl, isLoopbackUrl} from './share.js';
import type {IconSet} from './terminal-icons.js';

/** `name` says what the column is where its label is only an icon. */
export type ListColumn = {key: string; label: string; width: number; name?: string};
export type ListSortValue = string | number | null;
export type ListRow = {id: string; roomId: string; sessionId?: string; values: Record<string, string>; sortValues: Record<string, ListSortValue>};
export type ListSort = {key: string; descending: boolean};
export type ListedSession = SessionEntry & {state: string; receiverState: string | null; reportedModel: string | null};
export type ListedRoom = Omit<RoomEntry, 'sessions'> & {sessions: ListedSession[]; reachable: boolean; error: string | null; live: RoomListEntry['snapshot'] | null};
export type RoomListJson = {count: number; rooms: ListedRoom[]};

export const ROOM_COLUMNS: ListColumn[] = [
    {key: 'where', label: '', width: 2}, {key: 'name', label: 'Room', width: 26}, {key: 'type', label: 'Type', width: 10},
    {key: 'state', label: 'State', width: 14}, {key: 'agents', label: 'Agents', width: 8, name: 'Agents'},
    {key: 'people', label: 'People', width: 8, name: 'People'}, {key: 'latest', label: 'Latest message', width: 16},
    {key: 'created', label: 'Created (UTC)', width: 17}, {key: 'expires', label: 'Expires (UTC)', width: 17},
    {key: 'id', label: 'Room ID', width: 30}, {key: 'relay', label: 'Relay', width: 36}
];
export const SESSION_COLUMNS: ListColumn[] = [
    {key: 'name', label: 'Name', width: 24}, {key: 'kind', label: 'Kind', width: 8},
    {key: 'state', label: 'State', width: 16}, {key: 'receiver', label: 'Receiver', width: 16},
    {key: 'model', label: 'Model', width: 28}, {key: 'role', label: 'Role', width: 12},
    {key: 'joined', label: 'Joined (UTC)', width: 25}, {key: 'id', label: 'Session ID', width: 30}
];

/** Only snapshots: listing never joins, acknowledges messages, or starts model work. */
export async function loadRoomList(store: LocalStore, signal?: AbortSignal): Promise<RoomListEntry[]> {
    const entries = await Promise.all(store.rooms().map((room) => loadRoomEntry(store, room, signal)));
    // Reachability is a relay property. Ask once per loopback address, even with many rooms.
    const addresses = new Set(entries.filter((entry) => entry.reachable && isLoopbackUrl(entry.room.serverUrl)).map((entry) => entry.room.serverUrl));
    const shared = new Map<string, boolean>();
    await Promise.all([...addresses].map(async (url) => {
        const timeout = AbortSignal.timeout(1200);
        const client = new PairLobbyClient(url, undefined, signal ? AbortSignal.any([signal, timeout]) : timeout);
        const info = await client.describe();
        shared.set(url, Boolean(info?.shareUrls?.length || info?.discoverable));
    }));
    for (const entry of entries) {
        const reachable = shared.get(entry.room.serverUrl);
        if (reachable !== undefined) {
            entry.networkReachable = reachable;
        }
    }
    return entries;
}

async function loadRoomEntry(store: LocalStore, room: RoomEntry, signal?: AbortSignal, followed = false): Promise<RoomListEntry> {
    const credentials = [...new Set([store.credential(room.roomId, 'controller'), ...room.sessions.map((session) => store.credential(room.roomId, session.sessionId))].filter((value): value is string => Boolean(value)))];
    const client = new PairLobbyClient(room.serverUrl, undefined, signal);
    let why = 'no_saved_credential';
    try {
        for (const credential of credentials) {
            try {
                const snapshot = await client.snapshot(room.roomId, credential);
                // A room whose owner moved it is listed from its new address, once this device has saved it.
                if (!followed && snapshot.movedTo && await followMovedRoom(store, room, snapshot).catch(() => null)) {
                    return loadRoomEntry(store, store.room(room.roomId) ?? room, signal, true);
                }
                return {room, reachable: true, snapshot, lastMessageAt: snapshot.lastMessageAt ?? await latestMessageAt(client, credential, snapshot)};
            } catch (error) {
                why = error instanceof ProtocolError ? error.code : 'unreachable';
                if (!['unauthorized', 'participant_revoked', 'room_locked'].includes(why) || signal?.aborted) {
                    break;
                }
            }
        }
        return {room, reachable: false, why};
    } finally {
        client.closeLive();
    }
}

/** Where a room lives: on a hosted or cloud relay, on a relay other devices on the network reach, or on this device only. */
export type RoomLocation = 'online' | 'network' | 'device';

export const LOCATION_ICONS: Record<IconSet, Record<RoomLocation, string>> = {
    nerd: {online: '\uf0c2', network: '\uf1eb', device: '\uf108'},
    emoji: {online: '🌐', network: '📶', device: '💻'},
    symbols: {online: '◎', network: '≈', device: '▪'},
};
/** The Agents and People headers, as icons where the set has them. */
export const MEMBER_ICONS: Record<IconSet, {agents: string; people: string}> = {
    nerd: {agents: '\uee0d', people: '\uf007'},
    emoji: {agents: '🤖', people: '👤'},
    symbols: {agents: 'Agents', people: 'People'},
};

export const LOCATION_LABELS: Record<RoomLocation, string> = {online: 'online, on a hosted relay', network: 'on the local network or tailnet', device: 'on this device only'};

/** A loopback room may be reachable over the network even if an invite is required. */
export function roomLocation(serverUrl: string, networkReachable = false): RoomLocation {
    if (isHostedUrl(serverUrl) || new URL(serverUrl).protocol === 'https:') {
        return 'online';
    }
    return isLoopbackUrl(serverUrl) && !networkReachable ? 'device' : 'network';
}

/** A room list date: UTC to the minute, which is all a list needs. */
export function listDate(ms: number): string {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ');
}

/** The relay's address without the scheme, which the Where column already says. */
export function relayLabel(serverUrl: string): string {
    return serverUrl.replace(/^https?:\/\//, '');
}

/** Relays record when the last message arrived only since auto-close; before that, the time comes from the newest retained message. */
async function latestMessageAt(client: PairLobbyClient, credential: string, snapshot: RoomSnapshot): Promise<number | null> {
    if (snapshot.latestSeq === 0) {
        return null;
    }
    try {
        return (await lastMessage(client, credential, snapshot))?.sentAt ?? null;
    } catch {
        return null;
    }
}

/** How long ago something happened, in the largest whole unit: just now, 12 minutes ago, 5 hours ago, 3 days ago. */
export function timeAgo(at: number, now = Date.now()): string {
    const minutes = Math.floor(Math.max(0, now - at) / 60_000);
    const [amount, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 24 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / (24 * 60)), 'day'];
    if (amount === 0) {
        return 'just now';
    }
    return `${amount} ${unit}${amount === 1 ? '' : 's'} ago`;
}

function relayDown(entry: RoomListEntry): boolean {
    return !entry.reachable && entry.why === 'server_unavailable' && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(entry.room.serverUrl);
}

/**
 * What to do when this device's own relay is down, which takes every room on it
 * offline at once; null when it is not. Remote relays are someone else's to run.
 */
export function relayAdvice(entries: RoomListEntry[], covered: (port: number) => boolean = serviceCovers): string | null {
    const down = [...new Set(entries.filter(relayDown).map((entry) => entry.room.serverUrl))];
    if (!down.length) {
        return null;
    }
    const port = Number(new URL(down[0]!).port || 80);
    const option = port !== DEFAULT_RELAY_PORT ? ` --port ${port}` : '';
    const fix = covered(port) ? `Its service restarts it within 10 seconds; pairlobby service status${option} says why it stopped.` : platform() === 'darwin' ? `Start it with pairlobby service install${option}, which also keeps it running at login and after a crash.` : `Start it with pairlobby serve${option}.`;
    return `The relay at ${down.join(' and ')} is not running, so its rooms cannot be reached. ${fix}`;
}

function roomState(entry: RoomListEntry): string {
    if (relayDown(entry)) {
        return 'relay down';
    }
    return entry.snapshot?.lifecycle ?? ({room_expired: 'expired', room_not_found: 'missing', unauthorized: 'no access', participant_revoked: 'no access', no_saved_credential: 'no credential'}[entry.why ?? ''] || 'unreachable');
}

export function roomRows(entries: RoomListEntry[], icons: IconSet = 'symbols', now = Date.now()): ListRow[] {
    return entries.map((entry) => {
        const {room, snapshot, lastMessageAt} = entry;
        const latest = !snapshot ? 'Unknown' : lastMessageAt ? timeAgo(lastMessageAt, now) : 'None';
        const active = snapshot?.participants.filter((person) => !person.left && !person.revoked);
        const agents = active?.filter((person) => person.kind === 'agent').length ?? null;
        const people = active?.filter((person) => person.kind === 'human').length ?? null;
        const created = snapshot?.createdAt ?? room.createdAt;
        const expires = snapshot ? snapshot.expiresAt : room.expiresAt;
        const location = roomLocation(room.serverUrl, entry.networkReachable);
        const values = {where: LOCATION_ICONS[icons][location], name: snapshot?.name ?? room.name, type: snapshot && (snapshot.policy.type || !isHostedUrl(room.serverUrl)) ? roomType(snapshot.policy) : 'Unknown', state: roomState(entry), agents: agents === null ? 'Unknown' : String(agents), people: people === null ? 'Unknown' : String(people), latest, created: listDate(created), expires: expires === null ? 'Never' : listDate(expires), id: room.roomId, relay: relayLabel(room.serverUrl)};
        return {id: room.roomId, roomId: room.roomId, values, sortValues: {...values, where: location, agents, people, latest: lastMessageAt ?? null, created, expires: expires ?? Number.POSITIVE_INFINITY}};
    });
}

/** A room found on the network and open to it, which this device has not joined. */
export type NetworkRoom = {url: string; label: string; room: LocalRoom};

export const NETWORK_STATE = 'on network';

/** Rows for rooms not saved here: the relay tells only a name, an age and a head count before joining. */
export function networkRows(found: NetworkRoom[], icons: IconSet = 'symbols'): ListRow[] {
    return found.map(({url, label, room}) => {
        const location = roomLocation(url, true);
        const values = {where: LOCATION_ICONS[icons][location], name: room.name, type: room.type ?? 'public', state: NETWORK_STATE, agents: 'Unknown', people: `${room.participantCount} in room`, latest: 'Unknown', created: listDate(room.createdAt), expires: 'Unknown', id: room.roomId, relay: label === url || label === 'local network' ? relayLabel(url) : `${relayLabel(url)} (${label})`};
        return {id: room.roomId, roomId: room.roomId, values, sortValues: {...values, where: location, agents: null, people: room.participantCount, latest: null, created: room.createdAt, expires: null}};
    });
}

export const ACCOUNT_STATE = 'on your account';

/** Rows for rooms the logged-in account may enter but this device has not joined, such as one created on another computer. */
export function accountRows(rooms: OnlineRoom[], icons: IconSet = 'symbols'): ListRow[] {
    return rooms.map((room) => {
        const agents = room.participants.filter((participant) => participant.kind === 'agent').length;
        const people = room.participants.length - agents;
        const values = {where: LOCATION_ICONS[icons].online, name: room.name, type: room.private ? 'private' : 'Unknown', state: room.lifecycle === 'open' ? ACCOUNT_STATE : `${room.lifecycle}, ${ACCOUNT_STATE}`, agents: String(agents), people: String(people), latest: 'Unknown', created: listDate(room.createdAt), expires: room.expiresAt === null ? 'Never' : listDate(room.expiresAt), id: room.roomId, relay: room.shared ? `${relayLabel(room.server)} (shared with you)` : relayLabel(room.server)};
        return {id: room.roomId, roomId: room.roomId, values, sortValues: {...values, where: 'online', agents, people, latest: null, created: room.createdAt, expires: room.expiresAt ?? Number.POSITIVE_INFINITY}};
    });
}

/** An unanswered invitation to a hosted room: what the service tells before accepting. */
export type RoomInvite = {id: string; roomId: string; roomName: string; invitedBy: string; role: 'member' | 'guest'; agents: number; createdAt: number; expiresAt: number};

export const INVITED_STATE = 'invited';

/** Rows for rooms this account was invited into and has not answered; nothing from inside the room is known yet. */
export function invitationRows(invitations: RoomInvite[], icons: IconSet = 'symbols'): ListRow[] {
    return invitations.map((invitation) => {
        const values = {where: LOCATION_ICONS[icons].online, name: invitation.roomName, type: 'Unknown', state: INVITED_STATE, agents: 'Unknown', people: `by ${invitation.invitedBy}`, latest: 'Unknown', created: listDate(invitation.createdAt), expires: 'Unknown', id: invitation.roomId, relay: `answer by ${new Date(invitation.expiresAt).toISOString().slice(0, 10)}`};
        return {id: invitation.roomId, roomId: invitation.roomId, values, sortValues: {...values, where: 'online', agents: null, people: null, latest: null, created: invitation.createdAt, expires: null}};
    });
}

export function sessionRows(store: LocalStore, entry: RoomListEntry): ListRow[] {
    return entry.room.sessions.map((session) => {
        const member = entry.snapshot?.participants.find((person) => person.participantId === session.participantId);
        const config = session.kind === 'agent' ? receiverConfiguration(store, session.sessionId) : null;
        const receiver = config ? receiverStatus(store, session.sessionId) : null;
        const state = member ? member.revoked ? 'Removed' : member.left ? 'Left' : entry.snapshot?.lifecycle !== 'open' ? `Room ${entry.snapshot?.lifecycle}` : member.paused ? 'Paused' : member.muted ? 'Muted' : 'Joined' : 'Unknown';
        const threadId = receiver?.threadId || (!config || receiver?.state === 'stopped' ? session.conversationId : undefined);
        const runtime = config?.runtime ?? session.runtime;
        const reported = modelId(receiver?.model) ?? (runtime && threadId ? savedSessionModel({runtime, threadId, cwd: config?.cwd ?? session.cwd}) : undefined);
        const configured = config?.model ?? session.model;
        const model = session.kind === 'human' ? '—' : reported || (configured ? configured + '*' : threadId ? 'Not reported' : 'Not started');
        const role = member?.role ?? session.role;
        const values = {name: member?.displayName ?? session.displayName, kind: member?.kind ?? session.kind, state, receiver: receiver?.state ?? 'Not managed', model, role: role === 'controller' ? 'Admin' : role === 'guest' ? 'Visitor' : 'Member', joined: new Date(session.joinedAt).toISOString(), id: session.sessionId};
        return {id: session.sessionId, roomId: entry.room.roomId, sessionId: session.sessionId, values, sortValues: {...values, joined: session.joinedAt}};
    });
}

/** Stable sorting; unknown values stay at the end in either direction. */
export function sortListRows(rows: ListRow[], sort: ListSort): ListRow[] {
    return [...rows].sort((left, right) => {
        const a = left.sortValues[sort.key] ?? null;
        const b = right.sortValues[sort.key] ?? null;
        if (a === null || b === null) {
            return a === b ? left.id.localeCompare(right.id) : a === null ? 1 : -1;
        }
        const compared = typeof a === 'number' && typeof b === 'number' ? a < b ? -1 : a > b ? 1 : 0 : String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'});
        return (sort.descending ? -compared : compared) || left.id.localeCompare(right.id);
    });
}

export function roomListJson(store: LocalStore, entries: RoomListEntry[], sort: ListSort): RoomListJson {
    const byId = new Map(entries.map((entry) => [entry.room.roomId, entry]));
    return {count: entries.length, rooms: sortListRows(roomRows(entries), sort).map((row) => {
        const entry = byId.get(row.id)!;
        const sessions = new Map(sessionRows(store, entry).map((session) => [session.id, session]));
        return {...entry.room, name: entry.snapshot?.name ?? entry.room.name, type: row.values['type'] === 'Unknown' ? null : row.values['type'], reachable: entry.reachable, error: entry.why ?? null, live: entry.snapshot ?? null, sessions: entry.room.sessions.map((session) => {
            const values = sessions.get(session.sessionId)!.values;
            const model = values['model']!;
            return {...session, displayName: values['name']!, state: values['state']!, receiverState: values['receiver'] === 'Not managed' ? null : values['receiver']!, reportedModel: model.endsWith('*') || ['—', 'Not started', 'Not reported'].includes(model) ? null : model};
        })};
    })};
}

export async function leaveListedSession(store: LocalStore, roomId: string, sessionId: string): Promise<string> {
    const room = store.room(roomId);
    const session = room?.sessions.find((candidate) => candidate.sessionId === sessionId);
    if (!room || !session) {
        throw new UsageError('This saved session no longer exists. Refresh the list.');
    }
    const credential = store.credential(roomId, sessionId);
    if (!credential) {
        throw new UsageError('The session credential is unavailable; its room membership cannot be changed.');
    }
    const client = new PairLobbyClient(room.serverUrl);
    try {
        const snapshot = await client.snapshot(roomId, credential);
        const member = snapshot.participants.find((person) => person.participantId === session.participantId);
        if (!member) {
            throw new UsageError('This participant is not in the room snapshot. Refresh the list.');
        }
        const managed = Boolean(receiverConfiguration(store, sessionId));
        if (managed) {
            await stopReceiver(store, sessionId);
        }
        if (!member.left && !member.revoked && snapshot.lifecycle === 'open') {
            try {
                await client.leave(roomId, credential);
            } catch (error) {
                throw new Error(`${managed ? 'Receiver stopped, but ' : ''}Leaving the room was not confirmed: ${error instanceof Error ? error.message : String(error)}. Refresh before retrying.`);
            }
        }
        return snapshot.lifecycle !== 'open' ? `${managed ? 'Receiver stopped. ' : ''}Room is ${snapshot.lifecycle}; saved session retained.` : 'Session left; saved identity retained for rejoining.';
    } finally {
        client.closeLive();
    }
}

export type RoomRemoval = 'deleted' | 'already_gone';

/**
 * Whether this device may delete the room for everyone: it holds the owner credential
 * (the room was created here), or one of its sessions is an active admin of the room.
 * `entry` is the room as the list last loaded it; without a snapshot only ownership is known.
 */
/** Everyone still in the room apart from this device's own sessions. */
export function othersInRoom(room: RoomEntry, snapshot: RoomSnapshot): ParticipantView[] {
    const mine = new Set(room.sessions.map((session) => session.participantId));
    return snapshot.participants.filter((person) => !person.left && !person.revoked && !mine.has(person.participantId));
}

/** A few of their names, for a sentence: "Ana, Bo and 3 others". */
export function namesOf(people: ParticipantView[]): string {
    const names = people.slice(0, 3).map((person) => person.displayName);
    const rest = people.length - names.length;
    if (rest > 0) {
        return `${names.join(', ')} and ${rest} other${rest === 1 ? '' : 's'}`;
    }
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}

export function administersListedRoom(store: LocalStore, entry: RoomListEntry): boolean {
    if (store.credential(entry.room.roomId, 'controller')) {
        return true;
    }
    return entry.room.sessions.some((session) => entry.snapshot?.participants.some((person) => person.participantId === session.participantId && person.role === 'controller' && !person.left && !person.revoked && !person.muted) && Boolean(store.credential(entry.room.roomId, session.sessionId)));
}

/** The credential that may act on the whole room: the owner's, else an active admin session's. Null when this device has neither. */
async function administratorCredential(store: LocalStore, room: RoomEntry, client: PairLobbyClient): Promise<string | null> {
    const owner = store.credential(room.roomId, 'controller');
    if (owner) {
        return owner;
    }
    for (const session of room.sessions) {
        const credential = store.credential(room.roomId, session.sessionId);
        if (!credential) {
            continue;
        }
        try {
            const snapshot = await client.snapshot(room.roomId, credential);
            if (snapshot.participants.some((person) => person.participantId === session.participantId && person.role === 'controller' && !person.left && !person.revoked && !person.muted)) {
                return credential;
            }
        } catch (error) {
            if (!(error instanceof ProtocolError) || !['unauthorized', 'participant_revoked', 'room_locked'].includes(error.code)) {
                throw error;
            }
        }
    }
    return null;
}

/** Stops this device's receivers for a room that is about to disappear from it. Best effort: a receiver that is already gone is fine. */
async function stopRoomReceivers(store: LocalStore, room: RoomEntry): Promise<void> {
    for (const session of room.sessions) {
        if (receiverConfiguration(store, session.sessionId)) {
            await stopReceiver(store, session.sessionId).catch(() => undefined);
        }
    }
}

/**
 * Deletes a room and its history for everyone, then drops this device's record of it.
 * Owner or admin only. The relay has to answer: when it cannot be reached nothing is
 * removed, because deleting only the local record would leave the room running without
 * its owner.
 */
export async function deleteListedRoom(store: LocalStore, roomId: string): Promise<RoomRemoval> {
    const room = store.room(roomId);
    if (!room) {
        throw new UsageError('This room is no longer saved. Refresh the list.');
    }
    const client = new PairLobbyClient(room.serverUrl);
    let removal: RoomRemoval = 'deleted';
    try {
        const credential = await administratorCredential(store, room, client);
        if (!credential) {
            throw new UsageError('Deleting a room for everyone requires its owner or an admin.');
        }
        await client.delete(roomId, credential);
    } catch (error) {
        if (error instanceof ProtocolError && error.code === 'server_unavailable') {
            throw new UsageError(`could not reach ${room.serverUrl}, so the room was not deleted.\n  Start the server and try again, or drop this device's record of it:\n    pairlobby forget ${room.roomId}`);
        }
        if (!(error instanceof ProtocolError) || (error.code !== 'room_not_found' && error.code !== 'room_expired')) {
            throw error;
        }
        removal = 'already_gone';
    } finally {
        client.closeLive();
    }
    await stopRoomReceivers(store, room);
    store.forgetRoom(roomId);
    return removal;
}

/**
 * Removes a room from this device without deleting it: each local session leaves, its
 * receiver stops, and the saved record and credentials go. The room and everyone else
 * in it are unaffected. Leaving is best effort, so a relay that is gone cannot keep its
 * rooms in the list forever.
 */
export async function forgetListedRoom(store: LocalStore, roomId: string): Promise<void> {
    const room = store.room(roomId);
    if (!room) {
        throw new UsageError('This room is no longer saved. Refresh the list.');
    }
    for (const session of room.sessions) {
        await leaveListedSession(store, roomId, session.sessionId).catch(() => undefined);
    }
    await stopRoomReceivers(store, room);
    store.forgetRoom(roomId);
}

export async function closeListedRoom(store: LocalStore, roomId: string): Promise<void> {
    const room = store.room(roomId);
    if (!room) {
        throw new UsageError('This room is no longer saved. Refresh the list.');
    }
    const owner = store.credential(roomId, 'controller');
    const client = new PairLobbyClient(room.serverUrl);
    try {
        if (owner) {
            if ((await client.snapshot(roomId, owner)).lifecycle !== 'closed') {
                await client.close(roomId, owner);
            }
            return;
        }
        for (const session of room.sessions) {
            const credential = store.credential(roomId, session.sessionId);
            if (!credential) {
                continue;
            }
            try {
                const snapshot = await client.snapshot(roomId, credential);
                if (snapshot.participants.some((person) => person.participantId === session.participantId && person.role === 'controller' && !person.left && !person.revoked && !person.muted)) {
                    if (snapshot.lifecycle !== 'closed') {
                        await client.close(roomId, credential);
                    }
                    return;
                }
            } catch (error) {
                if (!(error instanceof ProtocolError) || !['unauthorized', 'participant_revoked', 'room_locked'].includes(error.code)) {
                    throw error;
                }
            }
        }
        throw new UsageError('Closing the whole room requires owner or admin access.');
    } finally {
        client.closeLive();
    }
}
