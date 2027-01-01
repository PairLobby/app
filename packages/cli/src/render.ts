//! Terminal output. Machine-readable JSON goes to stdout under --json;
//! everything diagnostic goes to stderr so a piped command stays parseable.

import type {ParticipantRole, RoomEvent, RoomInvitationChange, RoomSnapshot, RoomVisibility} from '@pairlobby/protocol';
import {ROOM_TYPE_SUMMARY, describeVisibility, failureLabel, formatFileSize, roomType} from '@pairlobby/protocol';
import {describeAutoClose, describeCloseReason} from './auto-close.js';
import {describeParticipantPermissionChange, describeRoomPermissionChange} from './permissions.js';
import type {OpenRequest, RoomEntry} from '@pairlobby/client';
import type {OnlineRoom} from './online.js';
import type {LocalRoomMatch} from './relay-discovery.js';

type ParticipantLabel = {displayName: string; kind: string};

export function out(line = ''): void {
    process.stdout.write(`${line}\n`);
}

export function note(line: string): void {
    process.stderr.write(`${line}\n`);
}

export function json(value: unknown): void {
    process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

/** Renders an expiry, including the case of a room that has none. */
export function expiryLine(expiresAt: number | null, now = Date.now()): string {
    return expiresAt === null ? 'never expires' : `expires ${relativeTime(expiresAt, now)}`;
}

export function relativeTime(at: number, now = Date.now()): string {
    const seconds = Math.round((at - now) / 1000);
    if (seconds === 0) {
        return 'just now';
    }
    const ahead = seconds > 0;
    const magnitude = Math.abs(seconds);
    const [value, unit] =
        magnitude < 60
            ? [magnitude, 'second']
            : magnitude < 3600
              ? [Math.round(magnitude / 60), 'minute']
              : magnitude < 86_400 ? [Math.round(magnitude / 3600), 'hour'] : [Math.round(magnitude / 86_400), 'day'];
    const plural = value === 1 ? '' : 's';
    return ahead ? `in ${value} ${unit}${plural}` : `${value} ${unit}${plural} ago`;
}

/** The device's own view: which rooms its agents joined, and in which sessions. */
export function renderRooms(rooms: RoomEntry[], now = Date.now()): void {
    if (rooms.length === 0) {
        out('No rooms on this device yet.');
        out('');
        out('  pairlobby create --name my-project     start one');
        out('  pairlobby join K7MP-4QWX               join one with an invite code');
        return;
    }
    const sorted = [...rooms].sort((a, b) => b.createdAt - a.createdAt);
    for (const room of sorted) {
        const expiry = room.expiresAt !== null && room.expiresAt <= now ? 'expired' : expiryLine(room.expiresAt, now);
        out(`${room.name}  ${dim(room.roomId)}`);
        out(`  ${room.serverUrl}  ·  ${expiry}${room.controls ? '  ·  you control this room' : ''}`);
        if (room.sessions.length === 0) {
            out('  no sessions on this device');
        }
        for (const session of room.sessions) {
            const runtime = session.runtime ? ` ${session.runtime}` : '';
            out(`  ${session.displayName}${runtime}  ${dim(session.sessionId)}`);
            out(
                `    ${session.kind}${session.role === 'controller' ? ', controller' : ''}  ·  read through #${session.lastReadSeq}  ·  joined ${relativeTime(session.joinedAt, now)}`
            );
            // What a human needs to leave the room and go talk to this agent directly.
            if (session.conversationId) {
                out(`    conversation ${session.conversationId}`);
            } else if (session.kind === 'agent') {
                out(`    ${dim('conversation unknown — pass --conversation or run: pairlobby session --conversation <id>')}`);
            }
            if (session.terminal) {
                out(`    ${dim(`terminal ${session.terminal}`)}`);
            }
            out(`    ${dim(session.cwd)}`);
        }
        out('');
    }
}

/** The header of a live room view: where you are, who you are, and who else is here. */
export function renderWatchHeader(snapshot: RoomSnapshot, meParticipantId: string, mySessionId: string, now = Date.now()): void {
    const active = snapshot.participants.filter((participant) => !participant.revoked && !participant.left);
    const people = active.filter((participant) => participant.kind === 'human').length;
    const agents = active.filter((participant) => participant.kind === 'agent').length;
    const me = snapshot.participants.find((participant) => participant.participantId === meParticipantId);

    out(`${snapshot.name}  ${dim(snapshot.roomId)}`);
    if (me) {
        out(`you are ${me.displayName}  ${dim(mySessionId)}`);
    }
    out(`${active.length} in the room: ${count(people, 'person', 'people')}, ${count(agents, 'agent', 'agents')}  ·  ${names(active)}`);
    out(`${snapshot.lifecycle}  ·  ${expiryLine(snapshot.expiresAt, now)}`);
    out('');
}

function count(value: number, one: string, many: string): string {
    return `${value} ${value === 1 ? one : many}`;
}

function names(participants: ParticipantLabel[]): string {
    return participants.map((participant) => participant.displayName).join(', ');
}

export interface RoomListEntry {
    networkReachable?: boolean;
    room: RoomEntry;
    reachable: boolean;
    snapshot?: RoomSnapshot;
    /** When the newest message was sent, or null when the room has none; absent when the room could not be read. */
    lastMessageAt?: number | null;
    why?: string;
}

/** `pairlobby list`: how many rooms, who is in each, and how each can be joined. */
export function renderRoomList(entries: RoomListEntry[], now = Date.now(), onAccount = false): void {
    if (entries.length === 0 && onAccount) {
        out('No rooms joined on this device.');
        out('');
        return;
    }
    if (entries.length === 0) {
        out('No rooms on this device.');
        out('');
        out('  pairlobby create --name my-project     start one');
        out('  pairlobby join K7MP-4QWX               join one with an invite code');
        return;
    }
    out(`${entries.length} ${entries.length === 1 ? 'room' : 'rooms'}`);
    out('');
    for (const entry of entries) {
        const {room, snapshot} = entry;
        out(`  ${room.name}  ${dim(room.roomId)}`);
        if (snapshot) {
            const active = snapshot.participants.filter((participant) => !participant.revoked && !participant.left);
            const people = active.filter((participant) => participant.kind === 'human').length;
            const agents = active.filter((participant) => participant.kind === 'agent').length;
            out(
                `    ${active.length} in the room: ${people} ${people === 1 ? 'person' : 'people'}, ${agents} ${agents === 1 ? 'agent' : 'agents'}  ${dim(active.map((participant) => participant.displayName).join(', '))}`
            );
            out(`    ${joinPolicyLine(snapshot)}`);
            out(`    ${snapshot.lifecycle}  ·  ${expiryLine(snapshot.expiresAt, now)}${room.controls ? '  ·  you control this room' : ''}`);
        } else {
            out(`    ${dim(`unreachable (${entry.why ?? 'no credential on this device'}) — showing local record only`)}`);
            out(`    ${room.sessions.length} local ${room.sessions.length === 1 ? 'session' : 'sessions'}  ·  ${room.serverUrl}`);
        }
        out('');
    }
}

/** Rooms the logged-in account may enter that this device has not joined yet, such as ones created on another computer. */
export function renderAccountRooms(rooms: OnlineRoom[], now = Date.now()): void {
    out(`${rooms.length} more on your account, not joined from this device`);
    out('');
    for (const room of rooms) {
        const agents = room.participants.filter((participant) => participant.kind === 'agent').length;
        const people = room.participants.length - agents;
        out(`  ${room.name}  ${dim(room.roomId)}`);
        out(`    ${room.participants.length} in the room: ${people} ${people === 1 ? 'person' : 'people'}, ${agents} ${agents === 1 ? 'agent' : 'agents'}  ${dim(room.participants.map((participant) => participant.displayName).join(', '))}`);
        out(`    ${room.lifecycle}  ·  ${expiryLine(room.expiresAt, now)}${room.private ? '  ·  private' : ''}${room.shared ? '  ·  shared with you' : room.owner ? '  ·  yours' : ''}`);
        out(`    ${dim(`pairlobby join online ${room.roomId}`)}`);
        out('');
    }
}

/** Rooms open to the local network or tailnet that this device has not joined yet. */
export function renderNetworkRooms(matches: LocalRoomMatch[]): void {
    out(`${matches.length} more on the local network or tailnet, not joined from this device`);
    out('');
    for (const {url, label, room} of matches) {
        const where = label && label !== url ? `  ·  ${label}` : '';
        out(`  ${room.name}  ${dim(room.roomId)}`);
        out(`    ${room.participantCount} in the room  ·  ${room.type ?? 'public'}  ·  ${url}${where}`);
        out(`    ${dim(`pairlobby join local ${room.roomId} --server ${url}`)}`);
        out('');
    }
}

/** Who a visibility setting names, in words. */
export function visibleTo(visibility: RoomVisibility): string {
    if (visibility === 'default') {
        return 'its owner\'s default';
    }
    return visibility === 'everyone' ? 'everyone on the relay' : `${describeVisibility(visibility)} and its owner`;
}

/** What a role change made someone: an admin, a member who can now post, or a member again. */
export function roleChange(role: ParticipantRole, previous: ParticipantRole): string {
    if (role === 'controller') {
        return 'an admin';
    }
    return previous === 'guest' ? 'a member and can post' : 'a member';
}

/** " (member, 1 agent)" for an invitation that says its terms; nothing for one that does not. */
export function invitationTerms(payload: RoomInvitationChange): string {
    if (payload.role === undefined) {
        return '';
    }
    const agents = payload.agents === undefined ? '' : payload.agents === 0 ? ', no agents' : `, ${payload.agents} agent${payload.agents === 1 ? '' : 's'}`;
    return ` (${payload.role === 'guest' ? 'read-only visitor' : 'member'}${agents})`;
}

/** Says plainly what type the room is and whether knowing the room id is enough to get in. */
function joinPolicyLine(snapshot: RoomSnapshot): string {
    const type = roomType(snapshot.policy);
    if (snapshot.policy.localJoin) {
        return `${type}: eligible network or team members can join by name without a code`;
    }
    const access = snapshot.policy.joinPolicy === 'open_to_guests' ? 'anyone with the room id can join as a read-only visitor' : 'an invite or authorized account is required';
    return `${type}: ${access}`;
}

export function renderSnapshot(snapshot: RoomSnapshot, now = Date.now()): void {
    out(`${snapshot.name}  ${dim(snapshot.roomId)}`);
    out(`  ${snapshot.lifecycle}  ·  ${expiryLine(snapshot.expiresAt, now)}  ·  ${snapshot.latestSeq} events`);
    out('');
    for (const participant of snapshot.participants) {
        const flags = [
            participant.revoked ? 'removed' : null,
            participant.left ? 'left' : null,
            participant.paused ? 'paused' : null,
            participant.role === 'controller' ? 'controller' : null
        ].filter(Boolean);
        out(`  ${participant.displayName}  ${dim(participant.participantId)}${flags.length > 0 ? `  [${flags.join(', ')}]` : ''}`);
        // Delivery, acknowledgement, and capability are three different facts; never collapse them into "online".
        const capability = participant.capabilities ? `cancel turn: ${yesNo(participant.capabilities.cancelTurn)}, unsolicited delivery: ${yesNo(participant.capabilities.deliverUnsolicited)}` : 'capabilities unreported';
        out(`    ${capability}`);
        if (participant.controlRevision > 0) {
            out(`    control revision ${participant.controlRevision}: ${participant.acknowledgedOutcome ?? 'no acknowledgement yet'}`);
        }
    }
}

/** Who is waiting on whom. An unanswered request is the quiet way a room stalls. */
export function renderOpenRequests(requests: OpenRequest[], names: Map<string, string>, now = Date.now()): void {
    if (requests.length === 0) {
        return;
    }
    out('');
    out(`waiting for a reply`);
    for (const request of requests) {
        const from = names.get(request.from) ?? request.from;
        const to = names.get(request.to) ?? request.to;
        const seen = request.state ?? (request.received ? 'has acknowledged delivery' : 'has not acknowledged delivery');
        out(`  ${from} -> ${to}  ${dim(`${describeWait(now - request.at)} ago, ${to} ${seen}`)}`);
        out(`    ${request.text.slice(0, 76)}${request.text.length > 76 ? '…' : ''}`);
    }
}

function describeWait(ms: number): string {
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds < 90) {
        return `${seconds}s`;
    }
    if (seconds < 5400) {
        return `${Math.round(seconds / 60)}m`;
    }
    return `${Math.round(seconds / 3600)}h`;
}

export function renderEvents(events: RoomEvent[], names: Map<string, string>): void {
    for (const event of events) {
        const sender = event.senderId ? (names.get(event.senderId) ?? event.senderId) : 'room';
        const targets = event.recipientIds ?? (event.recipientId ? [event.recipientId] : []);
        const to = event.allRecipients || targets.length > 1 ? ' -> all' : targets.length ? ` -> ${targets.map((id) => names.get(id) ?? id).join(', ')}` : '';
        out(`#${event.seq}  ${sender}${to}  ${dim(event.type)}`);
        out(`  ${describe(event)}`);
    }
}

function describe(event: RoomEvent): string {
    switch (event.type) {
        case 'message':
            return `${event.payload.text}${(event.payload.attachments ?? []).map((file) => `\n  file: ${file.name} · ${formatFileSize(file.size)} · ${file.fileId}`).join('')}`;
        case 'handover.offered':
            return `handover ${event.payload.handoverId} revision ${event.payload.revision}: ${event.payload.document.metadata.goal}`;
        case 'handover.accepted':
            return `accepted handover ${event.payload.handoverId} revision ${event.payload.revision}`;
        case 'handover.declined':
            return `declined handover ${event.payload.handoverId} revision ${event.payload.revision}${event.payload.reason ? `: ${event.payload.reason}` : ''}`;
        case 'participant.joined':
            return `${event.payload.displayName} joined as ${event.payload.role}`;
        case 'participant.renamed':
            return `${event.payload.previousName} is now ${event.payload.name}`;
        case 'participant.left':
            return 'left the room';
        case 'participant.revoked':
            return 'was removed from the room';
        case 'control.pause':
            return event.payload.interrupt ? `interrupt requested, revision ${event.payload.revision}` : `pause requested, revision ${event.payload.revision}`;
        case 'control.resume':
            return `resume requested, revision ${event.payload.revision}`;
        case 'control.ack':
            return `acknowledged revision ${event.payload.revision}: ${event.payload.outcome}`;
        case 'room.lock_changed':
            return event.payload.locked ? 'the room was locked' : 'the room was unlocked';
        case 'participant.mute_changed':
            return `${event.payload.participantId} was ${event.payload.muted ? 'muted' : 'unmuted'}`;
        case 'participant.role_changed':
            return `${event.payload.participantId} is now ${roleChange(event.payload.role, event.payload.previousRole)}`;
        case 'room.permissions_changed':
            return `command permissions changed: ${describeRoomPermissionChange(event.payload.permissions, event.payload.previous)}`;
        case 'participant.permissions_changed':
            return describeParticipantPermissionChange(event.payload.participantId, event.payload.permissions, event.payload.previous);
        case 'room.closed':
            return `the room was ${describeCloseReason(event.payload.reason)}`;
        case 'room.auto_close_changed':
            return `auto-close is now: ${describeAutoClose(event.payload.autoClose).toLowerCase()}`;
        case 'room.renamed':
            return `renamed from ${event.payload.previousName} to ${event.payload.name}`;
        case 'room.expiry_changed':
            return event.payload.expiresAt === null ? 'the room no longer expires' : `the room now expires ${relativeTime(event.payload.expiresAt)}`;
        case 'room.access_changed':
            if (event.payload.inviteRole) {
                return event.payload.inviteRole === 'guest' ? 'new invitations now admit read-only visitors' : 'new invitations now admit members who can speak';
            }
            return event.payload.joinPolicy === 'open_to_guests' ? 'the room is now open to read-only visitors' : 'the room is now invite only';
        case 'room.invitation_changed':
            return event.payload.state === 'withdrawn' ? `the invitation to @${event.payload.handle} was withdrawn` : `@${event.payload.handle} was invited${invitationTerms(event.payload)}`;
        case 'room.local_join_changed':
            return event.payload.localJoin ? 'anyone on the local network can now join by name' : 'joining by name on the local network is now off';
        case 'room.type_changed':
            return `the room is now ${event.payload.type}: ${ROOM_TYPE_SUMMARY[event.payload.type]}`;
        case 'room.visibility_changed':
            return `the room is now visible to ${visibleTo(event.payload.visibility)}`;
        case 'message.delivery_failed':
            return `${failureLabel(event.payload.stage)} for ${event.payload.eventId}: ${event.payload.reason} (failed attempt)`;
        case 'message.request_closed':
            return `${event.payload.outcome === 'dismissed' ? 'dismissed failed request' : 'cancelled request'} ${event.payload.eventId}${event.payload.reason ? `: ${event.payload.reason}` : ''}`;
        case 'message.received':
            return `${event.payload.stage === 'read' ? 'read' : 'received'} ${event.payload.eventId}${event.payload.action ? ` · ${event.payload.action.replaceAll('_', ' ')}` : ''}`;
        case 'conversation.turn_changed':
            return event.payload.detail ?? `speaking turns: ${event.payload.action} (${event.payload.mode})`;
    }
}

function yesNo(value: boolean): string {
    return value ? 'yes' : 'no';
}

const DIM = '\u001b[2m';
const RESET = '\u001b[0m';

function dim(text: string): string {
    return process.stdout.isTTY ? `${DIM}${text}${RESET}` : text;
}
