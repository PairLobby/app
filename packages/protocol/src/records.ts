//! Durable room records. Connection presence is transient; membership is not —
//! a member can be disconnected without leaving.

import {z} from 'zod';

import {MemberHandle, NameSource} from './names.js';
import {AdapterCapabilities, ControlOutcome, ParticipantKind, ParticipantRole} from './events.js';
import {AttemptId, EventId, HandoverId, ListingId, ParticipantId, RoomId, SessionId} from './ids.js';
import {HandoverDocument, HandoverState} from './handover.js';
import {AutoClosePolicySchema, CloseReasonSchema, MovedToSchema} from './auto-close.js';
import {PermissionSet} from './permissions.js';
import {RoomType} from './room-types.js';
import {RoomVisibility} from './visibility.js';
import {ABSOLUTE_MAX_FILE_BYTES} from './files.js';

export const RoomLifecycle = z.enum(['open', 'closed', 'expired', 'deleted']);
export type RoomLifecycle = z.infer<typeof RoomLifecycle>;

export const RoomPolicySchema = z.object({
    type: RoomType.optional(),
    joinPolicy: z.enum(['invite_only', 'open_to_guests']).default('invite_only'),
    inviteRole: z.enum(['member', 'guest']).optional(),
    autoClose: AutoClosePolicySchema.optional(),
    localJoin: z.boolean().optional(),
    permissions: PermissionSet.optional(),
    maxFileBytes: z.number().int().nonnegative().max(ABSOLUTE_MAX_FILE_BYTES).optional(),
    maxRetainedFileBytes: z.number().int().nonnegative().optional(),
    maxParticipants: z.number().int().min(2),
    maxEventPayloadBytes: z.number().int().min(1),
    maxRetainedEventBytes: z.number().int().min(1),
    maxRetainedEvents: z.number().int().min(1),
    roomLifetimeMs: z.number().int().min(1).nullable(),
    inviteLifetimeMs: z.number().int().min(1).nullable(),
    exportWindowMs: z.number().int().min(0),
    connectTicketLifetimeMs: z.number().int().min(1)
});

/**
 * How far one participant has received the room: every event up to `throughSeq`. One mark per
 * participant replaces a plain receipt event per message; `revision` says when it last moved.
 */
export const ReceiptMark = z.object({
    throughSeq: z.number().int().nonnegative(),
    revision: z.number().int().min(1),
    at: z.number().int().nonnegative()
});
export type ReceiptMark = z.infer<typeof ReceiptMark>;

/** What a colleague who reaches a shared agent through the directory may ask: questions answered without changing anything, or work as if invited. */
export const ListingContact = z.enum(['questions', 'tasks']);
export type ListingContact = z.infer<typeof ListingContact>;

/**
 * How a participant came into the room, when it was not on an ordinary invite: through the agent
 * directory, as `handle`, to reach `listingId`, under the contact rule the listing had then.
 */
export const ParticipantOrigin = z.object({
    directory: z.literal(true),
    handle: MemberHandle,
    listingId: ListingId,
    contact: ListingContact
});
export type ParticipantOrigin = z.infer<typeof ParticipantOrigin>;

export const RoomRecord = z.object({
    roomId: RoomId,
    /** Version of every authoritative room commit, including receipts and lease renewals. Absent on legacy data means zero. */
    stateRevision: z.number().int().nonnegative().optional(),
    requestRevision: z.number().int().nonnegative().optional(),
    snapshotRevision: z.number().int().nonnegative().optional(),
    name: z.string().min(1).max(64),
    createdAt: z.number().int().nonnegative(),
    /** Null for a room that does not expire. */
    expiresAt: z.number().int().nonnegative().nullable(),
    closedAt: z.number().int().nonnegative().nullable(),
    lifecycle: RoomLifecycle,
    locked: z.boolean().optional(),
    policy: RoomPolicySchema,
    controllerCredentialHash: z.string().length(64),
    /** The member whose personal token created the room. Absent when it was created without one. */
    owner: MemberHandle.optional(),
    /** Account on this desktop relay only. Omitted from snapshots, events and moves. */
    networkOwner: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    /** Which members see the room; absent means its owner's default. */
    visibility: RoomVisibility.optional(),
    /** Bumped by every control request so a late acknowledgement cannot overwrite newer state. */
    controlRevision: z.number().int().nonnegative(),
    turnMode: z.enum(['sequential', 'parallel']).optional(),
    turnRevision: z.number().int().nonnegative().optional(),
    turnChangedAt: z.number().int().nonnegative().optional(),
    allStartIndex: z.number().int().nonnegative().optional(),
    nextRequestSeq: z.number().int().nonnegative().optional(),
    /** When the last `message` was accepted; drives inactivity auto-close without scanning the transcript. */
    lastMessageAt: z.number().int().nonnegative().nullable().optional(),
    /** The agents-and-guests mode closes only after one has joined. */
    autoCloseArmed: z.boolean().optional(),
    /** Materialized membership count used to refresh deadlines without reloading the roster on every message. */
    activeAgentsAndGuests: z.number().int().nonnegative().optional(),
    /** The computed next auto-close deadline, or null; recomputed in every mutation. */
    autoCloseAt: z.number().int().nonnegative().nullable().optional(),
    closeReason: CloseReasonSchema.optional(),
    /** Set when the room was closed because its owner moved it to another relay. */
    movedTo: MovedToSchema.optional(),
    nextSeq: z.number().int().min(1),
    retainedEventBytes: z.number().int().nonnegative(),
    retainedEvents: z.number().int().nonnegative(),
    /** Receipt watermarks by participant id. Not events, so they never count against the retained limits. */
    receipts: z.record(z.string(), ReceiptMark).optional(),
    /** Bumped each time any watermark moves, so a reader asks only for what changed since it last looked. */
    receiptRevision: z.number().int().nonnegative().optional()
});
export type RoomRecord = z.infer<typeof RoomRecord>;

export const ParticipantRecord = z.object({
    participantId: ParticipantId,
    roomId: RoomId,
    /** A label for humans. Never an authentication identity and never a routing key on its own. */
    displayName: z.string().min(1).max(64),
    nameSource: NameSource.optional(),
    kind: ParticipantKind,
    role: ParticipantRole,
    /** Distinguishes two sessions of the same runtime in the same working directory. */
    sessionId: SessionId.nullable(),
    credentialHash: z.string().length(64),
    capabilities: AdapterCapabilities.nullable(),
    joinedAt: z.number().int().nonnegative(),
    revokedAt: z.number().int().nonnegative().nullable(),
    leftAt: z.number().int().nonnegative().nullable(),
    muted: z.boolean().optional(),
    /** This member's own allowances and refusals, ahead of the room's. Dropped when they stop being a member. */
    permissions: PermissionSet.optional(),
    /** The relay member this participant joined as, from the personal token sent at join. Absent without one. */
    member: MemberHandle.optional(),
    /** Set by the relay for a participant who came through the directory; never taken from a client request. */
    origin: ParticipantOrigin.optional()
});
export type ParticipantRecord = z.infer<typeof ParticipantRecord>;

export const InviteRedemption = z.enum(['unused', 'reserved', 'redeemed']);
export type InviteRedemption = z.infer<typeof InviteRedemption>;

export const InviteRecord = z.object({
    /** SHA-256 of the normalized code. The code itself is never stored. */
    digest: z.string().length(64),
    roomId: RoomId,
    role: ParticipantRole,
    defaultName: z.string().trim().min(1).max(64).optional(),
    /** Who minted it; a personal room admits only codes from its owner and admins. Absent on older invites. */
    issuedBy: z.enum(['owner', 'admin', 'member']).optional(),
    createdAt: z.number().int().nonnegative(),
    /** Null for an invite that does not expire. */
    expiresAt: z.number().int().nonnegative().nullable(),
    state: InviteRedemption,
    /**
     * A reusable code behaves as a seat: it admits one participant at a time and
     * becomes available again when that participant leaves. A single-use code is
     * spent on first redemption.
     */
    reusable: z.boolean().default(true),
    /** Set once an attempt reserves the invite, so a retry of that attempt recovers the same membership. */
    boundAttemptId: AttemptId.nullable(),
    boundCredentialHash: z.string().length(64).nullable(),
    redeemedParticipantId: ParticipantId.nullable(),
    /** Tombstone horizon: a consumed code stays unclaimable by anyone else until this time. */
    recoverableUntil: z.number().int().nonnegative().nullable(),
    /** Given to the participant this invite admits: set on invites the relay mints for directory contacts. */
    origin: ParticipantOrigin.optional()
});
export type InviteRecord = z.infer<typeof InviteRecord>;

export const HandoverRecord = z.object({
    handoverId: HandoverId,
    roomId: RoomId,
    senderId: ParticipantId,
    recipientId: ParticipantId,
    /** Immutable per revision. An amendment produces the next revision; acceptance names an exact one. */
    revision: z.number().int().min(1),
    document: HandoverDocument,
    state: HandoverState,
    offeredEventId: EventId,
    resolvedEventId: EventId.nullable(),
    resolvedAt: z.number().int().nonnegative().nullable()
});
export type HandoverRecord = z.infer<typeof HandoverRecord>;

export const ControlRecord = z.object({
    roomId: RoomId,
    targetParticipantId: ParticipantId,
    paused: z.boolean(),
    /** The latest pause also asked to stop the current turn. Absent on older records. */
    interruptRequested: z.boolean().optional(),
    revision: z.number().int().min(1),
    requestedAt: z.number().int().nonnegative(),
    acknowledgedRevision: z.number().int().nonnegative(),
    acknowledgedOutcome: ControlOutcome.nullable(),
    acknowledgedAt: z.number().int().nonnegative().nullable()
});
export type ControlRecord = z.infer<typeof ControlRecord>;

/** What a member sees about another participant. Credential hashes never leave the server. */
export const ParticipantView = z.object({
    participantId: ParticipantId,
    displayName: z.string(),
    nameSource: NameSource.optional(),
    kind: ParticipantKind,
    role: ParticipantRole,
    capabilities: AdapterCapabilities.nullable(),
    joinedAt: z.number().int().nonnegative(),
    revoked: z.boolean(),
    left: z.boolean(),
    paused: z.boolean(),
    muted: z.boolean().optional(),
    permissions: PermissionSet.optional(),
    controlRevision: z.number().int().nonnegative(),
    acknowledgedOutcome: ControlOutcome.nullable(),
    /** The revision the receiver last acknowledged, so a client can tell whether the latest control was answered. */
    acknowledgedRevision: z.number().int().nonnegative().optional(),
    interruptRequested: z.boolean().optional(),
    member: MemberHandle.optional(),
    origin: ParticipantOrigin.optional()
});
export type ParticipantView = z.infer<typeof ParticipantView>;

export const RoomSnapshot = z.object({
    roomId: RoomId,
    stateRevision: z.number().int().nonnegative().optional(),
    requestRevision: z.number().int().nonnegative().optional(),
    snapshotRevision: z.number().int().nonnegative().optional(),
    turnRevision: z.number().int().nonnegative().optional(),
    syncSupported: z.boolean().optional(),
    /** Absent on older relays, which only accept addressed-recipient receipts. */
    messageReceiptScope: z.enum(['recipient', 'members']).optional(),
    /** How plain receipts are kept here (see `RECEIPT_MODES`). Absent on older relays, which keep them as events. */
    receiptMode: z.enum(['events', 'both', 'watermark']).optional(),
    messageStagesSupported: z.boolean().optional(),
    /** The relay accepts a new attempt at a failed request and resolves the original when it is answered. */
    requestRecoverySupported: z.boolean().optional(),
    /** The relay can dismiss failed requests and cancel unresolved work without claiming success. */
    requestResolutionSupported: z.boolean().optional(),
    /** The relay can defer unresolved requests while a local provider is temporarily unavailable. */
    providerWaitSupported: z.boolean().optional(),
    rejoinSupported: z.boolean().optional(),
    renameSelfSupported: z.boolean().optional(),
    adminRolesSupported: z.boolean().optional(),
    /** The relay enforces per-command permissions for members and accepts changes to them. */
    permissionsSupported: z.boolean().optional(),
    /** The relay stores files, so messages may carry attachments. */
    filesSupported: z.boolean().optional(),
    fileDeletionSupported: z.boolean().optional(),
    /** The relay can hand the room over to another relay (`/move/*`). */
    moveSupported: z.boolean().optional(),
    inviteRoleSupported: z.boolean().optional(),
    autoCloseSupported: z.boolean().optional(),
    interruptSupported: z.boolean().optional(),
    lastMessageAt: z.number().int().nonnegative().nullable().optional(),
    autoCloseArmed: z.boolean().optional(),
    autoCloseAt: z.number().int().nonnegative().nullable().optional(),
    closeReason: CloseReasonSchema.optional(),
    /** Set when the room was closed because its owner moved it to another relay. */
    movedTo: MovedToSchema.optional(),
    quotedMessagesSupported: z.boolean().optional(),
    groupTurnsSupported: z.boolean().optional(),
    workingStatusSupported: z.boolean().optional(),
    turnMode: z.enum(['sequential', 'parallel']).optional(),
    name: z.string(),
    /** The relay member who created the room; absent on rooms created without a personal token and on older relays. */
    owner: MemberHandle.optional(),
    /** Which members see the room, on a room with an owner; absent means the owner's default. */
    visibility: RoomVisibility.optional(),
    lifecycle: RoomLifecycle,
    locked: z.boolean().optional(),
    createdAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative().nullable(),
    closedAt: z.number().int().nonnegative().nullable(),
    controlRevision: z.number().int().nonnegative(),
    latestSeq: z.number().int().nonnegative(),
    earliestSeq: z.number().int().nonnegative(),
    participants: z.array(ParticipantView),
    policy: RoomPolicySchema
});
export type RoomSnapshot = z.infer<typeof RoomSnapshot>;
