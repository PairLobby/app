//! The v1 HTTP contract. Every route authenticates and authorizes independently;
//! a generic events endpoint must not become a way around control authorization.

import {z} from 'zod';
import {NameSource, ParticipantName} from './names.js';

import {AdapterCapabilities, ParticipantKind, ParticipantRole, RoomEvent, SendEventRequest} from './events.js';
import {AttemptId, EventId, ParticipantId, RoomId, SessionId} from './ids.js';
import {HandoverRecord, RoomSnapshot} from './records.js';
import {ERROR_CODES} from './errors.js';
import {RoomFile} from './files.js';
import {AutoClosePolicySchema} from './auto-close.js';
import {PermissionChange} from './permissions.js';
import {RoomType} from './room-types.js';
import {DefaultVisibility, RoomVisibility} from './visibility.js';

export const ROUTES = {
    createRoom: {method: 'POST', path: '/v1/rooms'},
    redeemInvite: {method: 'POST', path: '/v1/invites/redeem'},
    createInvite: {method: 'POST', path: '/v1/rooms/:roomId/invites'},
    getRoom: {method: 'GET', path: '/v1/rooms/:roomId'},
    renameSelf: {method: 'POST', path: '/v1/rooms/:roomId/self/name'},
    rejoinRoom: {method: 'POST', path: '/v1/rooms/:roomId/rejoin'},
    turnQueue: {method: 'GET', path: '/v1/rooms/:roomId/turns'},
    turnMode: {method: 'POST', path: '/v1/rooms/:roomId/turns/mode'},
    turnControl: {method: 'POST', path: '/v1/rooms/:roomId/turns'},
    claimTurn: {method: 'POST', path: '/v1/rooms/:roomId/requests/:eventId/claim'},
    renewTurn: {method: 'POST', path: '/v1/rooms/:roomId/requests/:eventId/renew'},
    declareWorking: {method: 'POST', path: '/v1/rooms/:roomId/requests/:eventId/working'},
    passTurn: {method: 'POST', path: '/v1/rooms/:roomId/requests/:eventId/pass'},
    deferRequest: {method: 'POST', path: '/v1/rooms/:roomId/requests/:eventId/defer'},
    resumeRequest: {method: 'POST', path: '/v1/rooms/:roomId/requests/:eventId/resume'},
    resolveRequest: {method: 'POST', path: '/v1/rooms/:roomId/requests/:eventId/resolve'},
    readEvents: {method: 'GET', path: '/v1/rooms/:roomId/events'},
    sendEvent: {method: 'POST', path: '/v1/rooms/:roomId/events'},
    connectTicket: {method: 'POST', path: '/v1/rooms/:roomId/connect-ticket'},
    connect: {method: 'GET', path: '/v1/rooms/:roomId/connect'},
    control: {method: 'POST', path: '/v1/rooms/:roomId/control'},
    revokeParticipant: {method: 'DELETE', path: '/v1/rooms/:roomId/participants/:participantId'},
    renameRoom: {method: 'POST', path: '/v1/rooms/:roomId/name'},
    setExpiry: {method: 'POST', path: '/v1/rooms/:roomId/expiry'},
    setLocked: {method: 'POST', path: '/v1/rooms/:roomId/lock'},
    setMuted: {method: 'POST', path: '/v1/rooms/:roomId/participants/:participantId/mute'},
    uploadFile: {method: 'POST', path: '/v1/rooms/:roomId/files'},
    listFiles: {method: 'GET', path: '/v1/rooms/:roomId/files'},
    downloadFile: {method: 'GET', path: '/v1/rooms/:roomId/files/:fileId'},
    deleteFile: {method: 'DELETE', path: '/v1/rooms/:roomId/files/:fileId'},
    confirmFileReceipt: {method: 'POST', path: '/v1/rooms/:roomId/files/:fileId/receipt'},
    setRole: {method: 'POST', path: '/v1/rooms/:roomId/participants/:participantId/role'},
    setRoomPermissions: {method: 'POST', path: '/v1/rooms/:roomId/permissions'},
    setParticipantPermissions: {method: 'POST', path: '/v1/rooms/:roomId/participants/:participantId/permissions'},
    setAccess: {method: 'POST', path: '/v1/rooms/:roomId/access'},
    setRoomType: {method: 'POST', path: '/v1/rooms/:roomId/type'},
    joinAsGuest: {method: 'POST', path: '/v1/rooms/:roomId/guests'},
    closeRoom: {method: 'POST', path: '/v1/rooms/:roomId/close'},
    exportRoom: {method: 'GET', path: '/v1/rooms/:roomId/export'},
    deleteRoom: {method: 'DELETE', path: '/v1/rooms/:roomId'}
} as const;

const identity = z.object({
    displayName: ParticipantName,
    nameSource: NameSource.optional(),
    kind: ParticipantKind,
    sessionId: SessionId.optional(),
    capabilities: AdapterCapabilities.optional()
});

export const CreateRoomRequest = z.intersection(
    identity,
    z.object({
        name: z.string().min(1).max(64),
        /** Overrides the server default. Null, or omitted with no server default, means no expiry. */
        expiresAt: z.number().int().nonnegative().nullable().optional(),
        /** Client-generated so a lost response never strands a credential the caller does not hold. */
        controllerCredential: z.string().min(32).max(256),
        participantCredential: z.string().min(32).max(256),
        /** Absent creates a room without a type, as relays did before types. */
        type: RoomType.optional(),
        /** Who sees the room; needs a personal token, since a room without an owner is seen by everyone. Absent means the owner's default. */
        visibility: RoomVisibility.optional()
    })
);
export type CreateRoomRequest = z.infer<typeof CreateRoomRequest>;

export const CreateRoomResponse = z.object({
    room: RoomSnapshot,
    /** Set only when the desktop relay actually bound a verified account to this room. */
    networkAccountJoin: z.boolean().optional(),
    participantId: ParticipantId,
    invite: z.object({code: z.string(), expiresAt: z.number().int().nonnegative().nullable()})
});
export type CreateRoomResponse = z.infer<typeof CreateRoomResponse>;

export const RedeemInviteRequest = z.intersection(
    identity,
    z.object({
        code: z.string().min(1).max(32),
        useInviteName: z.boolean().optional(),
        /** Stable across retries of the same join, so a crashed redemption resumes instead of forking. */
        attemptId: AttemptId,
        attemptSecret: z.string().min(32).max(256),
        participantCredential: z.string().min(32).max(256)
    })
);
export type RedeemInviteRequest = z.infer<typeof RedeemInviteRequest>;

/**
 * Joining a room the caller's account is already allowed into, from any of its
 * devices, without an invite. Only servers with account login offer this; the
 * account itself is proven outside this body.
 */
export const AccountJoinRequest = z.intersection(
    identity,
    z.object({
        /** Stable across retries of the same join, so a lost response returns the same membership. */
        attemptId: AttemptId,
        attemptSecret: z.string().min(32).max(256),
        participantCredential: z.string().min(32).max(256)
    })
);
export type AccountJoinRequest = z.infer<typeof AccountJoinRequest>;

export const RedeemInviteResponse = z.object({
    roomId: RoomId,
    participantId: ParticipantId,
    role: ParticipantRole,
    room: RoomSnapshot
});
export type RedeemInviteResponse = z.infer<typeof RedeemInviteResponse>;

export const SetLockedRequest = z.object({locked: z.boolean()});
export const SetMutedRequest = z.object({muted: z.boolean()});
export const SetRoleRequest = z.object({role: z.enum(['member', 'controller'])});
export const SetPermissionsRequest = z.object({permissions: PermissionChange});
export type SetPermissionsRequest = z.infer<typeof SetPermissionsRequest>;
export const TurnClaimRequest = z.object({claimId: z.string().min(16).max(128)});
export const TurnTokenRequest = z.object({token: z.string().min(16).max(128)});
export const TurnModeRequest = z.object({mode: z.enum(['sequential', 'parallel'])});
export const TurnActionRequest = z.object({action: z.enum(['skip', 'cancel']), requestId: EventId.optional(), participantId: ParticipantId.optional()});
export const ResolveRequestRequest = z.object({action: z.enum(['dismiss', 'cancel']), reason: z.string().trim().min(1).max(1024).optional()});
export type ResolveRequestRequest = z.infer<typeof ResolveRequestRequest>;
export const ProviderWaitRequest = z.object({provider: z.string().min(1).max(32), model: z.string().min(1).max(128).optional(), limitKind: z.enum(['session', 'weekly', 'unknown']), detectedAt: z.number().int().nonnegative(), retryAt: z.number().int().nonnegative().nullable(), resetTimezone: z.string().min(1).max(128).nullable(), displayMessage: z.string().min(1).max(512), resetActionUrl: z.literal('https://clau.de/reset').nullable(), automaticRetry: z.boolean(), source: z.enum(['result', 'result_errors', 'stderr']).optional(), token: z.string().min(16).max(128)});

export const CreateInviteRequest = z.object({
    defaultName: z.string().trim().min(1).max(64).optional(),
    role: ParticipantRole.default('member'),
    reusable: z.boolean().default(true),
    /** Absolute expiry. Null means it never expires; omitted takes the room's policy. */
    expiresAt: z.number().int().nonnegative().nullable().optional()
});
export const CreateInviteResponse = z.object({code: z.string(), expiresAt: z.number().int().nonnegative().nullable(), reusable: z.boolean()});
export type CreateInviteResponse = z.infer<typeof CreateInviteResponse>;

/** The longest a relay holds `GET /v1/rooms/:roomId/events?wait=`, kept under the idle timeouts of common proxies and load balancers. */
export const MAX_EVENT_WAIT_MS = 25_000;

export const ReadEventsQuery = z.object({
    after: z.coerce.number().int().nonnegative().default(0),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    /** Milliseconds to hold the request open when nothing is newer than `after`; only a relay describing `long-poll` honours it. */
    wait: z.coerce.number().int().nonnegative().default(0),
    /** Also return the receipt watermarks that moved after this revision; only a relay describing `receipt-watermark` honours it. */
    receiptsAfter: z.coerce.number().int().nonnegative().optional(),
    stateAfter: z.coerce.number().int().nonnegative().optional(),
    snapshotAfter: z.coerce.number().int().nonnegative().optional()
});
export type ReadEventsQuery = z.infer<typeof ReadEventsQuery>;

/** How a client hears about new events: read again every so often, hold a read open, or keep a socket. */
export const LIVE_TRANSPORTS = ['poll', 'long-poll', 'websocket'] as const;
export type LiveTransport = (typeof LIVE_TRANSPORTS)[number];

/**
 * Names a relay lists in `features`. A client checks for one before relying on it;
 * a relay that does not describe itself is assumed to have whatever was usual before descriptions existed.
 */
export const RELAY_FEATURES = ['message-stages', 'files', 'file-retention', 'file-cleanup', 'local-join', 'network-account-join', 'owner-invite-required', 'invite-probe', 'create-token', 'token-login', 'receipt-watermark', 'member-tokens', 'directory', 'room-types', 'room-visibility', 'directory-contact', 'room-sync'] as const;
export type RelayFeature = (typeof RELAY_FEATURES)[number];

/**
 * How a relay keeps plain receipts. `events`: one `message.received` event per message and reader, as
 * before watermarks. `both`: those events, and a watermark per participant beside them, for a team
 * whose clients are not all updated yet. `watermark`: the watermark alone, and a plain receipt from an
 * older client moves it without adding an event. Read and action stages stay events in every mode.
 */
export const RECEIPT_MODES = ['events', 'both', 'watermark'] as const;
export type ReceiptMode = (typeof RECEIPT_MODES)[number];

/** `POST /v1/rooms/:id/receipts`: this participant has received every event up to `throughSeq`. */
export const ReceiptRequest = z.object({throughSeq: z.number().int().nonnegative()});
export type ReceiptRequest = z.infer<typeof ReceiptRequest>;

/** One participant's watermark as a read returns it. */
export const ReceiptUpdate = z.object({participantId: z.string(), throughSeq: z.number().int().nonnegative(), revision: z.number().int().min(1), at: z.number().int().nonnegative()});
export type ReceiptUpdate = z.infer<typeof ReceiptUpdate>;

export const ReceiptResponse = z.object({throughSeq: z.number().int().nonnegative(), receiptRevision: z.number().int().nonnegative()});
export type ReceiptResponse = z.infer<typeof ReceiptResponse>;

export const RelayLimits = z.object({
    maxParticipants: z.number().int().nonnegative(),
    maxEventPayloadBytes: z.number().int().nonnegative(),
    maxRetainedEvents: z.number().int().nonnegative(),
    maxRetainedEventBytes: z.number().int().nonnegative(),
    maxFileBytes: z.number().int().nonnegative(),
    maxRetainedFileBytes: z.number().int().nonnegative()
}).partial();
export type RelayLimits = z.infer<typeof RelayLimits>;

/**
 * `GET /v1/server`: what a relay is and can do. Every field is optional so an older or
 * smaller relay can say less; `transport` and `features` use open strings so a newer
 * relay's values do not make the whole description unreadable.
 */
export const ServerDescription = z.object({
    protocol: z.number().int().positive().optional(),
    /** The kernel's compatibility version, `major.minor`; see KERNEL_VERSION. */
    kernel: z.string().max(16).optional(),
    version: z.string().max(64).optional(),
    shareUrls: z.array(z.string()).optional(),
    discoverable: z.boolean().optional(),
    /** Stable random audience for single-use account tickets on desktop relays. */
    networkRelayId: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    features: z.array(z.string().max(64)).max(64).optional(),
    transport: z.object({live: z.string().max(32), maxWaitMs: z.number().int().positive().optional()}).optional(),
    limits: RelayLimits.optional(),
    receiptMode: z.enum(RECEIPT_MODES).optional()
});
export type ServerDescription = z.infer<typeof ServerDescription>;

export const ReadEventsResponse = z.object({
    events: z.array(RoomEvent),
    earliestSeq: z.number().int().nonnegative(),
    latestSeq: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    /** With `receiptsAfter`: the watermarks that moved since then, and the revision to ask after next time. */
    receipts: z.array(ReceiptUpdate).optional(),
    receiptRevision: z.number().int().nonnegative().optional(),
    /** With stateAfter: independent revisions avoid refreshing unchanged request, turn and roster projections. */
    stateRevision: z.number().int().nonnegative().optional(),
    requestRevision: z.number().int().nonnegative().optional(),
    snapshotRevision: z.number().int().nonnegative().optional(),
    turnRevision: z.number().int().nonnegative().optional(),
    snapshot: RoomSnapshot.optional(),
    autoCloseAt: z.number().int().nonnegative().nullable().optional(),
    lastMessageAt: z.number().int().nonnegative().nullable().optional()
});
export type ReadEventsResponse = z.infer<typeof ReadEventsResponse>;

export {SendEventRequest};

export const SendEventResponse = z.object({
    event: RoomEvent,
    /** True when the idempotency key replayed an already-accepted event. */
    deduplicated: z.boolean()
});
export type SendEventResponse = z.infer<typeof SendEventResponse>;

/**
 * A browser cannot set headers on a WebSocket handshake and a long-lived secret
 * must not sit in a query string, so `connect` takes a short-lived single-use
 * ticket minted here by an ordinary authenticated request. CLI clients may
 * instead present their participant credential as a handshake header.
 */
export const ConnectTicketResponse = z.object({ticket: z.string(), expiresAt: z.number().int().nonnegative()});
export type ConnectTicketResponse = z.infer<typeof ConnectTicketResponse>;

export const RenameRoomRequest = z.object({name: z.string().min(1).max(64)});
export type RenameRoomRequest = z.infer<typeof RenameRoomRequest>;

/** `expiresAt: null` means the room stops expiring. */
export const SetExpiryRequest = z.object({expiresAt: z.number().int().nonnegative().nullable()});
export type SetExpiryRequest = z.infer<typeof SetExpiryRequest>;

export const SetAccessRequest = z.object({joinPolicy: z.enum(['invite_only', 'open_to_guests'])});
export type SetAccessRequest = z.infer<typeof SetAccessRequest>;

export const SetInviteRoleRequest = z.object({inviteRole: z.enum(['member', 'guest'])});

export const SetAutoCloseRequest = z.object({autoClose: AutoClosePolicySchema});
export type SetAutoCloseRequest = z.infer<typeof SetAutoCloseRequest>;
export type SetInviteRoleRequest = z.infer<typeof SetInviteRoleRequest>;

/** Guest entry carries no invite code: knowing the room id is the whole claim. */
export const JoinAsGuestRequest = z.intersection(identity, z.object({participantCredential: z.string().min(32).max(256)}));
export type JoinAsGuestRequest = z.infer<typeof JoinAsGuestRequest>;

/** Joining a room open to the local network: the same claim as a guest, but admitted as a member. */
export const LocalJoinRequest = JoinAsGuestRequest;
export type LocalJoinRequest = JoinAsGuestRequest;

export const SetLocalJoinRequest = z.object({localJoin: z.boolean()});
export type SetLocalJoinRequest = z.infer<typeof SetLocalJoinRequest>;

export const SetRoomTypeRequest = z.object({type: RoomType});
export type SetRoomTypeRequest = z.infer<typeof SetRoomTypeRequest>;

export const SetVisibilityRequest = z.object({visibility: RoomVisibility});
export type SetVisibilityRequest = z.infer<typeof SetVisibilityRequest>;

/** A member's default visibility for their rooms; `everyone` until they set one. */
export const MemberDefaultVisibility = z.object({visibility: DefaultVisibility});
export type MemberDefaultVisibility = z.infer<typeof MemberDefaultVisibility>;

/** A room that devices on the relay's network may join by name. Only what is needed to choose one. */
/** `type` says what joining by name gives: public or the creator's private room, a member; protected, a visitor. */
export const LocalRoom = z.object({roomId: RoomId, name: z.string(), createdAt: z.number().int().nonnegative(), participantCount: z.number().int().nonnegative(), type: z.enum(['public', 'protected', 'private']).optional()});
export type LocalRoom = z.infer<typeof LocalRoom>;

export const LocalRoomsResponse = z.object({rooms: z.array(LocalRoom)});
export type LocalRoomsResponse = z.infer<typeof LocalRoomsResponse>;

export const ControlRequest = z.object({targetParticipantId: ParticipantId, paused: z.boolean(), interrupt: z.boolean().optional()});
export type ControlRequest = z.infer<typeof ControlRequest>;

export const ControlResponse = z.object({revision: z.number().int().min(1), event: RoomEvent});
export type ControlResponse = z.infer<typeof ControlResponse>;

export const ExportResponse = z.object({
    room: RoomSnapshot,
    events: z.array(RoomEvent),
    handovers: z.array(HandoverRecord),
    exportedAt: z.number().int().nonnegative(),
    /** False when retention already dropped events older than `room.earliestSeq`. */
    complete: z.boolean(),
    /** Every file a message carries, on a relay that stores files. Fetch the bytes with the download route. */
    files: z.array(RoomFile.partial({uploaderId: true, createdAt: true}).extend({archived: z.boolean().optional()})).optional()
});
export type ExportResponse = z.infer<typeof ExportResponse>;
export const ExportMetadata = ExportResponse.omit({events: true}).passthrough();
export type ExportMetadata = z.infer<typeof ExportMetadata>;
export const ExportStreamRecord = z.discriminatedUnion('kind', [
    z.object({kind: z.literal('metadata'), metadata: ExportMetadata}),
    z.object({kind: z.literal('event'), event: RoomEvent}),
    z.object({kind: z.literal('complete'), events: z.number().int().nonnegative()})
]);
export type ExportStreamRecord = z.infer<typeof ExportStreamRecord>;

export const ErrorResponse = z.object({
    error: z.object({
        code: z.enum(ERROR_CODES),
        message: z.string(),
        retryAfterMs: z.number().int().nonnegative().optional(),
        earliestAvailableSeq: z.number().int().nonnegative().optional(),
        currentRevision: z.number().int().nonnegative().optional()
    })
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;
