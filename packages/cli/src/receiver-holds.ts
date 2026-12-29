import type {LocalStore, RoomEntry} from '@pairlobby/client';
import type {ParticipantView} from '@pairlobby/protocol';
import {UsageError} from './context.js';
import {manualReceiveCaller} from './manual-receive.js';
import type {ManualReceiveCallerHints} from './manual-receive.js';

export const SELF_HOLD = 'An agent cannot pause, interrupt or mute its own receiver. It stays available for room requests. A person with permission can still pause it.';

/** A room owner can have a local agent in the same room. Check the caller before sending a controller command. */
export function assertNotSelfPause(store: LocalStore, room: RoomEntry, targetId: string, hints: ManualReceiveCallerHints): void {
    const target = room.sessions.find((session) => session.participantId === targetId && session.kind === 'agent');
    if (!target) {
        return;
    }
    const scopes = [hints.sessionId, process.env['PAIRLOBBY_SESSION']].filter(Boolean);
    if (scopes.length && !scopes.includes(target.sessionId) && !scopes.includes(targetId)) {
        return;
    }
    // Without an explicit session an agent cannot distinguish multiple local seats safely.
    if (manualReceiveCaller(store, hints).agent) {
        throw new UsageError(SELF_HOLD);
    }
}

export function isOwnAgent(people: readonly ParticipantView[], actorId: string, targetId: string): boolean {
    return actorId === targetId && people.some((person) => person.participantId === actorId && person.kind === 'agent');
}

type HeldRecipient = Pick<ParticipantView, 'participantId' | 'displayName' | 'paused' | 'muted'>;

/** A transport receipt is possible even when the relay is holding the next turn. */
export function heldRecipients(people: readonly ParticipantView[], recipients: readonly string[]): HeldRecipient[] {
    const selected = new Set(recipients);
    return people
        .filter((person) => selected.has(person.participantId) && person.kind === 'agent' && (person.paused || person.muted))
        .map(({participantId, displayName, paused, muted}) => ({participantId, displayName, paused, muted}));
}
