//! The relay kernel: every protocol rule a relay applies, over Web `Request`/`Response`,
//! so each platform only adapts its transport, storage, ordering and timers (`ports.ts`).
//!
//! A request goes through two halves. `edge` admits it and answers what needs no room;
//! otherwise it names the room. `inRoom` then runs it inside that room. A platform with
//! one process calls `handle`, which does both; one with an object per room, such as a
//! Worker in front of Durable Objects, calls `edge` in front and `inRoom` in the object.

import {
    INVITE_PROBE_LENGTH,
    CreateInviteRequest,
    CreateRoomRequest,
    KERNEL_VERSION,
    NETWORK_TICKET_HEADER,
    networkTicketScope,
    PROTOCOL_VERSION,
    PROTOCOL_VERSION_HEADER,
    FileId,
    FILE_SIZE_HEADER,
    MAX_EVENT_WAIT_MS,
    ProtocolError,
    ReadEventsQuery,
    ReceiptRequest,
    RedeemInviteRequest,
    JoinAsGuestRequest,
    LocalJoinRequest,
    RoomId,
    hashCredential,
    newId,
    normalizeInviteCode,
    SetLocalJoinRequest,
    SetRoomTypeRequest,
    SetVisibilityRequest,
    MemberDefaultVisibility,
    RenameRoomRequest,
    RenameSelfRequest,
    SendEventRequest,
    SetAccessRequest,
    SetInviteRoleRequest,
    SetAutoCloseRequest,
    SetLockedRequest,
    MoveCommitRequest,
    SetMutedRequest,
    SetPermissionsRequest,
    SetRoleRequest,
    TurnClaimRequest,
    TurnTokenRequest,
    TurnModeRequest,
    TurnActionRequest,
    ResolveRequestRequest,
    ProviderWaitRequest,
    SetExpiryRequest,
    ControlRequest,
    ListingPresenceRequest,
    ListingId,
    ShareListingRequest,
    toListingView
} from '@pairlobby/protocol';
import type {ErrorCode, ListingRecord, LiveTransport, LocalRoom, ProviderWait, ReceiptMode, RelayLimits, ServerDescription} from '@pairlobby/protocol';
import {FileReceiptRequest, FileRetentionRequest} from '@pairlobby/protocol';

import type {Admission, RelayMember} from './admission.js';
import type {RoomChangeNotifier} from './changes.js';
import {directExecutor} from './ports.js';
import type {RequestContext, RoomConnections, RoomExecutor, Scheduler} from './ports.js';
import type {CreateRoomInput, RoomService} from './service.js';
import type {DirectoryStore} from './store.js';

export type NetworkTicketVerifier = (relayId: string, scope: string, ticket: string) => Promise<string | null>;
export type NetworkAccounts = {relayId: string; verify: NetworkTicketVerifier};

export interface RelayOptions {
    /** Optional desktop-only proof service. Never infer an identity from a request body or handle. */
    networkAccounts?: NetworkAccounts;
    /** Restrict creation independently of who can join this relay. */
    mayCreate?: (context: RequestContext) => boolean;
    service: RoomService;
    /** Host account/quota hooks may have their own HTTP errors; protocol errors always retain the kernel's mapping. */
    extensionError?: (error: unknown) => Response | undefined;
    /** Orders each room's work; defaults to running it as it comes, for a platform that orders it already. */
    executor?: RoomExecutor;
    /** Wakes `tick` for the next auto-close. Absent means the platform runs `tick` itself, such as from a Durable Object alarm. */
    scheduler?: Scheduler;
    /**
     * The room an invite code's digest belongs to, which `edge` needs before any room sees the code.
     * Defaults to the service's own store; a relay with one store per room passes its directory.
     */
    inviteRoom?: (digest: string) => Promise<string | null>;
    /**
     * True when the relay sits behind a proxy or a public address. Every caller then arrives from
     * the proxy, so no connection proves a caller is local, and joining by name is refused.
     */
    behindProxy?: boolean;
    /**
     * True when the proxy in front of the relay is itself the access gate: it lets through only
     * callers who may use the relay (a company network, a VPN). Every caller behind it then counts
     * as local, so finding and joining rooms by name work for all of them. Set it only when nothing
     * but that proxy can reach the relay. Ignored without `behindProxy`.
     */
    proxyIsAccessGate?: boolean;
    /**
     * Exact origins a browser may call from. A CLI sends no `Origin`, so an
     * unexpected one means a web page is talking to us — including a malicious
     * page reaching for loopback.
     */
    allowedOrigins?: string[];
    /** `Host` values to accept, defeating DNS rebinding against a local server. */
    allowedHosts?: string[] | ((host: string) => boolean);
    /** What only the adapter knows for `GET /v1/server`: its share addresses and its build. Every relay answers the path. */
    serverInfo?: () => ServerInfo;
    /**
     * Wakes held reads. Present means the relay offers long-poll: `GET .../events?wait=` waits for a change
     * instead of answering empty. Only a relay whose writes all pass through one process can offer it.
     */
    changes?: RoomChangeNotifier;
    /**
     * How clients hear about new events, when the relay knows. Defaults to `long-poll` with `changes` and is
     * otherwise left out, so a client keeps its own rule; a relay with a socket hub says `websocket`.
     */
    transport?: LiveTransport;
    connections?: RoomConnections;
    /** Account/plan policy may prepare a creation; the kernel still validates the wire body and chooses the room ID. */
    prepareCreate?: (context: RoomCreationContext) => Promise<CreateRoomInput>;
    /** Features beyond those the router can see for itself. */
    features?: string[];
    /**
     * Answers `GET /v1/invites/probe?prefix=`: whether any invite this server issued
     * has a digest starting with that prefix. Lets a client on the same network find
     * the relay behind a bare code; absent means the path is unknown.
     */
    inviteProbe?: (prefix: string) => Promise<boolean>;
    /**
     * Whether this request came from the relay's own device, its local network or its
     * tailnet. Only a transport that sees the connection's real address can say; absent
     * means never, so joining by name is refused.
     */
    peerIsLocal?: (request: Request, context: RequestContext) => boolean;
    /**
     * Open rooms that allow local joins, matching a name or all of them; answers `GET /v1/rooms/local[?name=]`.
     * `member` is the logged-in caller, if any: on a relay with personal tokens, only rooms they see are listed.
     */
    localRooms?: (name?: string, member?: RelayMember | null, networkAccount?: string) => Promise<LocalRoom[]>;
    /** The create token and rate limits; absent means anyone who reaches the relay may create rooms and try codes freely. */
    admission?: Admission;
    /** Answers `GET /.well-known/pairlobby.json`, which tells `pairlobby setup` who this relay is and how to log in. */
    discovery?: () => DiscoveryDocument;
    /**
     * Token-mode login: answers `GET /api/online/account` for a caller holding the team
     * token (the create token) or a personal token, with the member it names or null for
     * the team token. Absent means the path is unknown. Needs `admission`.
     */
    accountCheck?: (request: Request, member: RelayMember | null) => RelayAccount;
    /**
     * The agent directory's store. Present, with personal tokens in `admission`, means the relay
     * offers `directory`: members share agents from their rooms under `/v1/directory`.
     */
    directory?: DirectoryStore;
    /** The member with this handle, or null; lets the directory tell an unknown handle from one with nothing shared. */
    memberByHandle?: (handle: string) => RelayMember | null;
}

export type RoomCreationContext = {input: CreateRoomInput; body: Record<string, unknown>; request: Request};

/**
 * Internal claim from `edge` to `inRoom`: the member whose personal token came with a room
 * creation or an invite redemption. `edge` removes any copy a caller sent.
 */
export const MEMBER_HEADER = 'x-pairlobby-member';

/** The answer to a directory request without a personal token, such as one with the team token. */
export const DIRECTORY_NEEDS_MEMBER = 'the directory needs a personal login: ask your relay admin for a personal token, then pairlobby login';

/** Listings the sweep checks per page. */
const SWEEP_PAGE = 100;

/** Where `edge` sends a request that needs a room: the room's id, and the request to run there. */
export type RoomRoute = {roomId: string; request: Request};

export interface Relay {
    /** Both halves in one process. */
    handle(request: Request, context?: RequestContext): Promise<Response>;
    /** Admission and every route that needs no room. A request reaching `inRoom` must have come through here. */
    edge(request: Request, context?: RequestContext): Promise<Response | RoomRoute>;
    /** A request `edge` sent to `roomId`, run in that room's order. */
    inRoom(request: Request, roomId: string, context?: RequestContext): Promise<Response>;
    /**
     * `auto-close` closes rooms whose auto-close time has passed, then plans the next wake-up.
     * `directory-sweep` deletes listings whose room or agent is gone; a platform runs it about hourly.
     */
    tick(kind: 'auto-close' | 'directory-sweep'): Promise<void>;
}

/** What a deployment says about itself to `pairlobby setup`. */
export interface DiscoveryDocument {
    version: 1;
    name?: string;
    /** `members` says people log in with their own tokens, so a login names a person. */
    login: {mode: 'token' | 'none'; tokenHelp?: string; verify?: string; members?: boolean};
    relays: string[];
    features: string[];
    support?: string;
}

/** The account a team token stands for: no person, just where its rooms go. */
export interface TeamAccount {
    email: null;
    userId: 'team';
    name: string | null;
    server: string;
    handle: null;
}

/** The account a personal token stands for: one member, by handle. */
export interface MemberAccount {
    email: null;
    userId: `member:${string}`;
    name: string | null;
    server: string;
    handle: string;
}

export type RelayAccount = TeamAccount | MemberAccount;

export interface ServerInfo {
    /** Addresses other devices can use to reach this server; empty when it only listens on this device. */
    shareUrls: string[];
    /** True when a device on the same network or tailnet can find this server from an invite code alone. */
    discoverable?: boolean;
    /** The relay's own version, so a client can tell when it runs an older build than the CLI. */
    version?: string;
}

const JSON_HEADERS = {'content-type': 'application/json; charset=utf-8', [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION)};

export function createRelay(options: RelayOptions): Relay {
    const {service} = options;
    const executor = options.executor ?? directExecutor();
    const inviteRoom = options.inviteRoom ?? ((digest: string) => service.inviteRoom(digest));
    const peerIsLocal = (request: Request, context: RequestContext) => options.behindProxy ? Boolean(options.proxyIsAccessGate && options.peerIsLocal) : Boolean(options.peerIsLocal?.(request, context));

    async function edge(request: Request, context: RequestContext = {}): Promise<Response | RoomRoute> {
        try {
            return await edgeRoute(claiming(request, null), context, options, inviteRoom, peerIsLocal);
        } catch (error) {
            return failure(error, options);
        }
    }

    async function inRoom(request: Request, roomId: string, context: RequestContext = {}): Promise<Response> {
        const write = !['GET', 'HEAD'].includes(request.method.toUpperCase());
        try {
            if (request.method === 'POST' && new URL(request.url).pathname.endsWith('/files')) {
                // Uploads enter the executor for reservation, each chunk and finalization, never while waiting on network bytes.
                return await roomRoute(request, roomId, context, {...options, executor});
            }
            if (request.method === 'GET' && new URL(request.url).pathname.endsWith('/events') && options.changes) {
                const query = ReadEventsQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
                if (query.wait > 0) {
                    return await readWaiting(options.service, options.changes, executor, request, roomId, bearer(request), query);
                }
            }
            // Complete the outbound account check before entering the per-room write queue.
            let account: string | undefined;
            if (options.networkAccounts && request.method === 'POST' && request.headers.has(NETWORK_TICKET_HEADER)) {
                const path = new URL(request.url).pathname;
                if ((path === '/v1/rooms' || path === `/v1/rooms/${roomId}/local-join`) && peerIsLocal(request, context)) {
                    account = await networkAccount(request, options);
                }
            }
            return await executor.run(roomId, write, () => roomRoute(request, roomId, context, options, account));
        } catch (error) {
            // Exceptions leave the executor before they become HTTP responses, so a transactional executor can roll back.
            return failure(error, options);
        }
    }

    async function tick(kind: 'auto-close' | 'directory-sweep'): Promise<void> {
        if (kind === 'directory-sweep') {
            if (options.directory) {
                await sweepDirectory(options.directory);
            }
            return;
        }
        const scheduler = options.scheduler;
        await executor.run(null, true, async () => {
            try {
                const result = await service.closeDueRooms();
                const files = await service.expireFiles();
                const deadlines = [result.nextAt, files.nextAt].filter((at): at is number => at !== null);
                await scheduler?.plan(result.more || files.more ? Date.now() : deadlines.length ? Math.min(...deadlines) : null);
            } catch {
                await scheduler?.plan(Date.now() + 60_000);
            }
        });
    }

    /** Readers already skip a gone room's listings; this only stops the rows piling up. */
    async function sweepDirectory(directory: DirectoryStore): Promise<void> {
        for (let after = '', page: ListingRecord[]; (page = await directory.listings(after, SWEEP_PAGE)).length > 0; after = page.at(-1)!.listingId) {
            for (const listing of page) {
                // Loading a room may close it on its auto-close deadline, so the check is a write in the room's order.
                if (!(await executor.run(listing.roomId, true, () => service.listable(listing.roomId, listing.participantId)))) {
                    await directory.deleteListing(listing.listingId);
                }
            }
        }
    }

    return {
        edge,
        inRoom,
        tick,
        async handle(request, context = {}) {
            const routed = await edge(request, context);
            if (routed instanceof Response) {
                return routed;
            }
            const response = await inRoom(routed.request, routed.roomId, context);
            // Every write may change an auto-close deadline, so the wake-up is planned again after it.
            if (options.scheduler && !['GET', 'HEAD'].includes(request.method.toUpperCase())) {
                await tick('auto-close');
            }
            return response;
        }
    };
}

function failure(error: unknown, options: RelayOptions): Response {
    if (error instanceof ProtocolError) {
        return errorResponse(error.code, error.message, error.httpStatus, error.details);
    }
    if (isSchemaError(error) || error instanceof SyntaxError) {
        return errorResponse('invalid_request', 'the request body did not match the protocol schema', 400);
    }
    const extension = options.extensionError?.(error);
    if (extension) {
        return extension;
    }
    return errorResponse('server_unavailable', 'the server could not complete this request', 503);
}

type InviteRoomLookup = (digest: string) => Promise<string | null>;
type PeerCheck = (request: Request, context: RequestContext) => boolean;

async function edgeRoute(request: Request, context: RequestContext, options: RelayOptions, inviteRoom: InviteRoomLookup, peerIsLocal: PeerCheck): Promise<Response | RoomRoute> {
    const guard = checkHeaders(request, options);
    if (guard) {
        return guard;
    }
    const url = new URL(request.url);
    const path = url.pathname;
    const segments = path.split('/').filter(Boolean);
    const method = request.method.toUpperCase();
    if (method === 'GET' && path === '/v1/server') {
        return json(describe(options));
    }
    if (options.inviteProbe && method === 'GET' && path === '/v1/invites/probe') {
        const prefix = url.searchParams.get('prefix') ?? '';
        if (!new RegExp(`^[0-9a-f]{${INVITE_PROBE_LENGTH}}$`).test(prefix)) {
            return errorResponse('invalid_request', `prefix must be ${INVITE_PROBE_LENGTH} lowercase hex digits`, 400);
        }
        return json({known: await options.inviteProbe(prefix)});
    }
    if (options.discovery && method === 'GET' && path === '/.well-known/pairlobby.json') {
        return new Response(JSON.stringify(options.discovery()), {status: 200, headers: {...JSON_HEADERS, 'cache-control': 'public, max-age=300'}});
    }
    if (options.accountCheck && options.admission && method === 'GET' && path === '/api/online/account') {
        const member = await options.admission.beforeAccountCheck(request, context);
        return json(options.accountCheck(request, member));
    }
    const local = await routeLocal(request, context, options, peerIsLocal);
    if (local) {
        return local;
    }
    if (segments[0] !== 'v1') {
        return errorResponse('invalid_request', 'unknown path', 404);
    }
    if (segments[1] === 'directory') {
        return directoryEdge(request, context, segments, method, options);
    }
    // A new room gets its id here, because a relay with an object per room routes by it.
    if (segments[1] === 'rooms' && segments.length === 2 && method === 'POST') {
        if (options.mayCreate && !options.mayCreate(context)) {
            return errorResponse('unauthorized', 'Create a room on this relay from the device running it. Other devices can join with an invite.', 401);
        }
        const member = (await options.admission?.beforeCreate(request, context)) ?? null;
        return {roomId: newId('room'), request: claiming(request, member)};
    }
    // A code names its room only through its digest; the room then checks the code itself.
    if (segments[1] === 'invites' && segments[2] === 'redeem' && method === 'POST') {
        await options.admission?.beforeRedeem(request, context);
        const body = await request.text();
        const input = RedeemInviteRequest.parse(JSON.parse(body));
        const normalized = normalizeInviteCode(input.code);
        const roomId = normalized ? await inviteRoom(await hashCredential(normalized)) : null;
        if (!roomId) {
            await options.admission?.afterUnknownInvite(request, context);
            throw new ProtocolError('invite_unknown', normalized ? 'that invite code is not valid' : 'that invite code is not well formed');
        }
        const member = (await options.admission?.member(request)) ?? null;
        return {roomId, request: claiming(new Request(request.url, {method: request.method, headers: request.headers, body}), member)};
    }
    if (segments[1] !== 'rooms' || segments.length < 3) {
        return errorResponse('invalid_request', 'unknown path', 404);
    }
    return {roomId: segments[2]!, request};
}

/**
 * The directory's routes. Each needs a personal token; sharing and heartbeats also go to the
 * listing's room, which checks the agent's credential. Someone else's listing is answered like a missing one.
 */
async function directoryEdge(request: Request, context: RequestContext, segments: string[], method: string, options: RelayOptions): Promise<Response | RoomRoute> {
    const {directory, admission} = options;
    if (directory && admission?.memberTokens && segments.length === 2 && method === 'GET') {
        return directoryRead(request, context, directory, options);
    }
    if (directory && admission?.memberTokens && segments[2] === 'defaults' && segments.length === 3) {
        return memberDefaults(request, method, directory, await admission.member(request));
    }
    if (!directory || !admission?.memberTokens || segments[2] !== 'listings' || segments.length > 5) {
        return errorResponse('invalid_request', 'unknown path', 404);
    }
    const member = await admission.member(request);
    if (segments.length === 3 && method === 'POST') {
        if (!member) {
            return errorResponse('unauthorized', DIRECTORY_NEEDS_MEMBER, 403);
        }
        const body = await request.text();
        const {roomId} = ShareListingRequest.parse(JSON.parse(body));
        return {roomId, request: claiming(new Request(request.url, {method, headers: request.headers, body}), member)};
    }
    const listing = segments[3] ? await directory.listing(segments[3]) : null;
    // An agent may take its own listing down with its credential alone; the room checks that it is the listed agent.
    if (segments.length === 4 && method === 'DELETE' && !member && listing && request.headers.has('authorization')) {
        return {roomId: listing.roomId, request};
    }
    if (!member) {
        return errorResponse('unauthorized', DIRECTORY_NEEDS_MEMBER, 403);
    }
    // Anyone who sees a listing may contact it; its room mints the code.
    if (segments.length === 5 && segments[4] === 'contact' && method === 'POST') {
        if (!listing || !(await options.service.listingVisible(listing, member.handle))) {
            return errorResponse('invalid_request', 'no such listing', 404);
        }
        await admission.beforeContact(request, context, member, listing.listingId);
        return {roomId: listing.roomId, request: claiming(request, member)};
    }
    if (!listing || listing.owner !== member.handle) {
        return errorResponse('invalid_request', 'no such listing', 404);
    }
    if (segments.length === 4 && method === 'DELETE') {
        await directory.deleteListing(listing.listingId);
        return new Response(null, {status: 204, headers: JSON_HEADERS});
    }
    if (segments.length === 5 && segments[4] === 'presence' && method === 'PUT') {
        return {roomId: listing.roomId, request: claiming(request, member)};
    }
    return errorResponse('invalid_request', 'unknown path', 404);
}

/** Listings the caller sees: a room they cannot see, or a listing that no longer stands, is left out as if it did not exist. */
async function visibleListings(listings: ListingRecord[], handle: string, service: RoomService): Promise<ListingRecord[]> {
    return service.visibleListings(listings, handle);
}

/** Maximum candidates in one directory page, including candidates the caller cannot see. */
const DIRECTORY_PAGE = 500;

/** `GET /v1/directory[?owner=]`: the shared agents the caller sees, one owner's or everyone's. */
async function directoryRead(request: Request, context: RequestContext, directory: DirectoryStore, options: RelayOptions): Promise<Response> {
    const member = await options.admission!.member(request);
    if (!member) {
        return errorResponse('unauthorized', DIRECTORY_NEEDS_MEMBER, 403);
    }
    await options.admission!.beforeDirectory(request, context, member);
    const query = new URL(request.url).searchParams;
    const owner = query.get('owner')?.trim().replace(/^@/, '').toLowerCase();
    const after = query.has('after') ? ListingId.parse(query.get('after')) : '';
    const limit = Number(query.get('limit') ?? DIRECTORY_PAGE);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > DIRECTORY_PAGE) {
        throw new ProtocolError('invalid_request', `directory limit must be between 1 and ${DIRECTORY_PAGE}`);
    }
    const candidates = owner ? await directory.ownerListings(owner, after, limit + 1) : await directory.listings(after, limit + 1);
    const all = candidates.slice(0, limit);
    const now = Date.now();
    const listings = await Promise.all((await visibleListings(all, member.handle, options.service)).map(async (listing) => toListingView(listing, {now, lastMessageAt: await directory.lastMessageAt(listing.roomId, listing.participantId), ownerName: options.memberByHandle?.(listing.owner)?.name})));
    const knownHandle = owner && options.memberByHandle ? {knownHandle: options.memberByHandle(owner) !== null || all.length > 0} : {};
    return json({listings, ...knownHandle, next: candidates.length > limit ? all.at(-1)!.listingId : null});
}

/** `GET` and `PUT /v1/directory/defaults`: the caller's own default visibility for their rooms, `everyone` until set. */
async function memberDefaults(request: Request, method: string, directory: DirectoryStore, member: RelayMember | null): Promise<Response> {
    if (!member) {
        return errorResponse('unauthorized', DIRECTORY_NEEDS_MEMBER, 403);
    }
    if (method === 'GET') {
        return json({visibility: (await directory.memberDefault(member.handle)) ?? 'everyone'});
    }
    if (method === 'PUT') {
        const {visibility} = MemberDefaultVisibility.parse(await request.json());
        await directory.setMemberDefault(member.handle, visibility);
        return json({visibility});
    }
    return errorResponse('invalid_request', 'unknown path', 404);
}

/**
 * The directory's work inside a room: the agent's credential is checked against the room as it
 * is now, so an agent that left, a closed room or another participant's credential is refused.
 */
async function listingInRoom(request: Request, roomId: string, segments: string[], method: string, directory: DirectoryStore, service: RoomService): Promise<Response> {
    const member = claimedMember(request);
    // A contact holds no credential in the room yet; the edge has checked their login and that they see it.
    if (segments.length === 5 && segments[4] === 'contact' && method === 'POST' && member) {
        const listing = await directory.listing(segments[3]!);
        if (!listing || listing.roomId !== roomId) {
            return errorResponse('invalid_request', 'no such listing', 404);
        }
        return json(await service.contactInvite(roomId, listing, member));
    }
    const credential = bearer(request);
    if (segments.length === 3 && method === 'POST' && member) {
        const input = ShareListingRequest.parse(await request.json());
        const {participantId, agentName, roomName, at} = await service.listingSubject(roomId, credential, member);
        const existing = await directory.listingFor(roomId, participantId);
        const listing: ListingRecord = {
            listingId: existing?.listingId ?? newId('listing'),
            roomId,
            participantId,
            owner: member,
            agentName,
            roomName,
            topic: input.topic,
            contact: input.contact,
            connection: input.connection,
            ...(input.runtime ? {runtime: input.runtime} : {}),
            ...(input.model ? {model: input.model} : {}),
            availability: existing?.availability ?? null,
            lastSeenAt: existing?.lastSeenAt ?? null,
            createdAt: existing?.createdAt ?? at,
            updatedAt: at,
        };
        await directory.putListing(listing);
        return json({listing: toListingView(listing, {now: at, lastMessageAt: await directory.lastMessageAt(roomId, participantId)})}, existing ? 200 : 201);
    }
    const listing = segments[3] ? await directory.listing(segments[3]) : null;
    if (!listing || listing.roomId !== roomId || (member !== undefined && listing.owner !== member)) {
        return errorResponse('invalid_request', 'no such listing', 404);
    }
    const subject = await service.listingSubject(roomId, credential, listing.owner);
    if (subject.participantId !== listing.participantId) {
        throw new ProtocolError('unauthorized', 'this credential is not the listed agent\'s');
    }
    if (segments.length === 4 && method === 'DELETE') {
        await directory.deleteListing(listing.listingId);
        return new Response(null, {status: 204, headers: JSON_HEADERS});
    }
    if (segments.length === 5 && segments[4] === 'presence' && method === 'PUT' && member) {
        const input = ListingPresenceRequest.parse(await request.json());
        const updated: ListingRecord = {...listing, agentName: subject.agentName, roomName: subject.roomName, availability: input.availability, lastSeenAt: subject.at, updatedAt: subject.at, ...(input.model ? {model: input.model} : {}), ...(input.connection ? {connection: input.connection} : {})};
        await directory.putListing(updated);
        return json({listing: toListingView(updated, {now: subject.at, lastMessageAt: await directory.lastMessageAt(roomId, listing.participantId)})});
    }
    return errorResponse('invalid_request', 'unknown path', 404);
}

/** The request with `MEMBER_HEADER` naming `member`, or without it for null; unchanged when it already says so. */
function claiming(request: Request, member: RelayMember | null): Request {
    if (request.headers.get(MEMBER_HEADER) === (member?.handle ?? null)) {
        return request;
    }
    const headers = new Headers(request.headers);
    headers.delete(MEMBER_HEADER);
    if (member) {
        headers.set(MEMBER_HEADER, member.handle);
    }
    return new Request(request, {headers});
}

/** The verified member `edge` put on a request; only `edge` may set it. */
function claimedMember(request: Request): string | undefined {
    return request.headers.get(MEMBER_HEADER) ?? undefined;
}

async function networkAccount(request: Request, options: RelayOptions): Promise<string | undefined> {
    const ticket = request.headers.get(NETWORK_TICKET_HEADER);
    const accounts = options.networkAccounts;
    if (!ticket || !accounts) {
        return undefined;
    }
    if (!/^[0-9a-f]{64}$/.test(ticket)) {
        throw new ProtocolError('unauthorized', 'Invalid network ticket');
    }
    const url = new URL(request.url);
    const scope = await networkTicketScope(url.pathname + url.search, request.method === 'GET' ? '' : await request.clone().text());
    const subject = await accounts.verify(accounts.relayId, scope, ticket);
    if (!subject || !/^[0-9a-f]{64}$/.test(subject)) {
        throw new ProtocolError('unauthorized', 'Could not verify the network account. Check the account service on both devices, sign in again or join with a code.');
    }
    return subject;
}

const NOT_LOCAL = 'joining by name is only open to devices on this relay\'s local network or tailnet; ask for an invite code';
const NOT_LOGGED_IN = 'joining by name on this relay needs your personal token: pairlobby login';

/**
 * Finding and joining rooms by name: both need a caller the transport vouches is local, or on a
 * relay with personal tokens, a member. A lookup is answered here; a join is counted like an
 * invite redemption and goes on to its room carrying the member, who the room then records.
 */
async function routeLocal(request: Request, context: RequestContext, options: RelayOptions, peerIsLocal: PeerCheck): Promise<Response | RoomRoute | null> {
    const url = new URL(request.url);
    const segments = url.pathname.split('/').filter(Boolean);
    const method = request.method.toUpperCase();
    const lookup = method === 'GET' && segments.length === 3 && segments[0] === 'v1' && segments[1] === 'rooms' && segments[2] === 'local';
    const join = method === 'POST' && segments.length === 4 && segments[0] === 'v1' && segments[1] === 'rooms' && segments[3] === 'local-join';
    if (!lookup && !join) {
        return null;
    }
    if (lookup && !options.localRooms) {
        return errorResponse('invalid_request', 'unknown path', 404);
    }
    const member = options.admission?.memberTokens ? await options.admission.member(request) : null;
    if (!member && !peerIsLocal(request, context)) {
        return errorResponse('unauthorized', options.admission?.memberTokens ? NOT_LOGGED_IN : NOT_LOCAL, 401);
    }
    if (lookup) {
        const account = await networkAccount(request, options);
        // A verified account may also see the private rooms it created on this relay.
        if (!url.searchParams.has('name')) {
            return json({rooms: await options.localRooms!(undefined, member, account)});
        }
        const name = (url.searchParams.get('name') ?? '').trim();
        if (name.length === 0 || name.length > 64) {
            return errorResponse('invalid_request', 'name must be 1–64 characters', 400);
        }
        return json({rooms: await options.localRooms!(name, member, account)});
    }
    await options.admission?.beforeRedeem(request, context);
    return {roomId: RoomId.parse(segments[2]), request: claiming(request, member)};
}

/** The relay's own account of itself, from what this router was given: nothing is claimed that it was not. */
export function describe(options: RelayOptions): ServerDescription {
    const profile = options.service.relayProfile();
    const features = [
        ...(profile.files ? ['files', 'stream-files'] : []),
        ...(profile.fileRetention ? ['file-retention', 'file-cleanup'] : []),
        // Joining by name needs rooms to list and a way to tell who may: the connection, or a personal token.
        ...(options.localRooms && ((options.peerIsLocal && (!options.behindProxy || options.proxyIsAccessGate)) || options.admission?.memberTokens) ? ['local-join'] : []),
        ...(options.inviteProbe ? ['invite-probe'] : []),
        ...(options.admission?.createTokenRequired ? ['create-token'] : []),
        ...(options.accountCheck && options.admission ? ['token-login'] : []),
        ...(options.admission?.memberTokens ? ['member-tokens'] : []),
        ...(options.directory && options.admission?.memberTokens ? ['directory'] : []),
        ...(profile.receiptMode !== 'events' ? ['receipt-watermark'] : []),
        'room-types', 'room-sync', 'stream-export',
        ...(options.directory && options.admission?.memberTokens ? ['room-visibility', 'directory-contact'] : []),
        ...(options.networkAccounts ? ['network-account-join'] : []),
        ...(options.features ?? [])
    ];
    const transport = options.transport ?? (options.changes ? 'long-poll' : undefined);
    const description = describeRelay({limits: profile.limits, features, receiptMode: profile.receiptMode, ...(transport ? {transport} : {}), ...(options.serverInfo ? {info: options.serverInfo()} : {})});
    return options.networkAccounts ? {...description, networkRelayId: options.networkAccounts.relayId} : description;
}

export type RelayDescriptionInput = {limits: RelayLimits; features: string[]; transport?: LiveTransport; receiptMode?: ReceiptMode; info?: ServerInfo};

/**
 * `GET /v1/server` for any relay, including one that answers it outside this router, such as
 * a Worker in front of Durable Objects. Every relay speaking this protocol has message stages.
 */
export function describeRelay({limits, features, transport, receiptMode, info}: RelayDescriptionInput): ServerDescription {
    return {
        protocol: PROTOCOL_VERSION,
        kernel: KERNEL_VERSION,
        ...info,
        features: [...new Set(['message-stages', ...features])],
        ...(transport ? {transport: {live: transport, ...(transport === 'long-poll' ? {maxWaitMs: MAX_EVENT_WAIT_MS} : {})}} : {}),
        limits,
        ...(receiptMode ? {receiptMode} : {})
    };
}

/**
 * A read that waits: registered before reading so a write in between still wakes it, and
 * answered as soon as anything is newer than `after`, at the deadline, or on any other change
 * to the room, so the client rereads whatever else it watches.
 */
async function readWaiting(service: RoomService, changes: RoomChangeNotifier, executor: RoomExecutor, request: Request, roomId: string, credential: string, query: ReadEventsQuery): Promise<Response> {
    const waiting = await changes.wait(roomId, Math.min(query.wait, MAX_EVENT_WAIT_MS), request.signal);
    if (!waiting) {
        throw new ProtocolError('rate_limited', 'the relay cannot hold another read right now; retry shortly', {retryAfterMs: 1000});
    }
    const read = () => executor.run(roomId, false, () => service.read(roomId, credential, query.after, query.limit, query.receiptsAfter, query.stateAfter === undefined ? undefined : {stateAfter: query.stateAfter, snapshotAfter: query.snapshotAfter}));
    try {
        const page = await read();
        if (page.events.length > 0 || (page.receipts?.length ?? 0) > 0 || (query.stateAfter !== undefined && page.stateRevision !== query.stateAfter)) {
            return json(page);
        }
        await waiting.changed;
        // A deadline also reconciles a missed notification. No transaction or room queue is held while waiting.
        return json(await read());
    } finally {
        waiting?.cancel();
    }
}

/** Everything inside one room. Admission already happened in `edge`. */
async function roomRoute(request: Request, roomId: string, context: RequestContext, options: RelayOptions, account?: string): Promise<Response> {
    const {service, admission} = options;
    const url = new URL(request.url);
    const segments = url.pathname.split('/').filter(Boolean);
    const method = request.method.toUpperCase();

    if (segments[1] === 'directory' && options.directory) {
        return listingInRoom(request, roomId, segments, method, options.directory, service);
    }

    if (segments[1] === 'rooms' && segments.length === 2 && method === 'POST') {
        const body = await request.json();
        const input = CreateRoomRequest.parse(body);
        const member = claimedMember(request);
        const initial: CreateRoomInput = {...input, roomId, ...(member ? {owner: member, member} : {}), ...(account && input.type === 'private' ? {networkOwner: account} : {})};
        const prepared = options.prepareCreate ? await options.prepareCreate({input: initial, body: body as Record<string, unknown>, request}) : initial;
        const created = await service.createRoom({...prepared, roomId});
        return json({room: created.snapshot, participantId: created.participantId, invite: created.invite, ...(prepared.networkOwner ? {networkAccountJoin: true} : {})}, 201);
    }

    if (segments[1] === 'invites' && segments[2] === 'redeem' && method === 'POST') {
        const input = RedeemInviteRequest.parse(await request.json());
        const member = claimedMember(request);
        try {
            const result = await service.redeemInvite({...input, ...(member ? {member} : {})});
            return json({roomId: result.roomId, participantId: result.participantId, role: result.role, room: result.snapshot});
        } catch (error) {
            if (error instanceof ProtocolError && error.code === 'invite_unknown') {
                await admission?.afterUnknownInvite(request, context);
            }
            throw error;
        }
    }

    if (method === 'POST' && segments.length === 4 && segments[3] === 'local-join') {
        const input = LocalJoinRequest.parse(await request.json());
        const member = claimedMember(request);
        const result = await service.joinOnLocalNetwork(roomId, {...input, ...(member ? {member} : {})}, account);
        return json({roomId: result.roomId, participantId: result.participantId, role: result.role, room: result.snapshot});
    }

    // Guest entry is the one room route with no credential: knowing the id is the claim.
    if (method === 'POST' && segments[3] === 'guests') {
        const input = JoinAsGuestRequest.parse(await request.json());
        const result = await service.joinAsGuest(roomId, input);
        return json({roomId: result.roomId, participantId: result.participantId, role: result.role, room: result.snapshot});
    }

    if (method === 'GET' && segments.length === 4 && segments[3] === 'connect' && options.connections) {
        return options.connections.connect(roomId, request, (participantId) => service.connectedSnapshot(roomId, participantId));
    }

    const credential = bearer(request);

    if (segments.length === 3 && method === 'GET') {
        return json(await service.snapshot(roomId, credential));
    }
    if (segments.length === 3 && method === 'DELETE') {
        await service.delete(roomId, credential);
        return new Response(null, {status: 204, headers: JSON_HEADERS});
    }

    switch (`${method} ${segments[3]}`) {
        case 'POST connect-ticket': {
            if (!options.connections) {
                throw new ProtocolError('unsupported_capability', 'this relay does not offer sockets');
            }
            const connection = await service.connection(roomId, credential);
            const expiresAt = Date.now() + connection.snapshot.policy.connectTicketLifetimeMs;
            const ticket = await options.connections.ticket(roomId, connection.participantId, expiresAt, request);
            return json({ticket, expiresAt});
        }
        case 'GET turns':
            return json(await service.turns.status(roomId, credential));
        case 'POST turns': {
            const input = await readOptionalJson(request);
            if (segments[4] === 'mode') {
                return json(await service.turns.mode(roomId, credential, TurnModeRequest.parse(input).mode));
            }
            return json(await service.turns.control(roomId, credential, TurnActionRequest.parse(input)));
        }
        case 'POST self': {
            if (segments.length !== 5 || segments[4] !== 'name') {
                return errorResponse('invalid_request', 'unknown self operation', 404);
            }
            return json(await service.renameSelf(roomId, credential, RenameSelfRequest.parse(await request.json())));
        }
        case 'POST rejoin':
            return json(await service.rejoin(roomId, credential));
        case 'POST invites': {
            const {role, reusable, expiresAt, defaultName} = CreateInviteRequest.parse(await readOptionalJson(request));
            return json(await service.mintInvite(roomId, credential, role, reusable, expiresAt, defaultName), 201);
        }
        case 'POST requests': {
            if (segments[4] && segments[5] === 'claim') {
                return json(await service.turns.claim(roomId, credential, segments[4], TurnClaimRequest.parse(await request.json()).claimId));
            }
            if (segments[4] && segments[5] === 'working') {
                await service.turns.working(roomId, credential, segments[4], TurnTokenRequest.parse(await request.json()).token);
                return json({ok: true});
            }
            if (segments[4] && segments[5] === 'renew') {
                return json(await service.turns.renew(roomId, credential, segments[4], TurnTokenRequest.parse(await request.json()).token));
            }
            if (segments[4] && segments[5] === 'pass') {
                await service.turns.pass(roomId, credential, segments[4], TurnTokenRequest.parse(await request.json()).token);
                return json({ok: true});
            }
            if (segments[4] && segments[5] === 'defer') {
                const input = ProviderWaitRequest.parse(await request.json());
                const {token, model, source, ...wait} = input;
                const providerWait: ProviderWait = {...wait, ...(model ? {model} : {}), ...(source ? {source} : {})};
                await service.turns.defer(roomId, credential, segments[4], token, providerWait);
                return json({ok: true});
            }
            if (segments[4] && segments[5] === 'resume') {
                return json(await service.turns.resume(roomId, credential, segments[4]));
            }
            if (segments[4] && segments[5] === 'resolve') {
                return json(await service.resolveRequest(roomId, credential, segments[4], ResolveRequestRequest.parse(await request.json())));
            }
            if (segments[4] && segments[5] === 'ack') {
                return json(await service.acknowledgeMessage(roomId, credential, segments[4]));
            }
            return errorResponse('invalid_request', 'unknown request operation', 404);
        }
        case 'GET requests': {
            if (segments[4]) {
                return json(await service.request(roomId, credential, segments[4]));
            }
            const query = ReadEventsQuery.parse(Object.fromEntries(url.searchParams));
            return json(await service.requests(roomId, credential, query.after, query.limit, url.searchParams.get('to') ?? undefined, url.searchParams.get('turns') === '1'));
        }
        case 'POST files': {
            if (segments[4] && segments[5] === 'receipt' && segments.length === 6) {
                return json(await service.confirmFileReceipt(roomId, credential, FileId.parse(segments[4]), FileReceiptRequest.parse(await request.json())));
            }
            if (segments.length !== 4) {
                return errorResponse('invalid_request', 'unknown file operation', 404);
            }
            const name = url.searchParams.get('name') ?? '';
            if (!name.trim() || name.length > 1024) {
                return errorResponse('invalid_request', 'name the file with ?name=', 400);
            }
            const declared = request.headers.get(FILE_SIZE_HEADER) ?? request.headers.get('content-length');
            if (!request.body || !declared || !/^\d+$/.test(declared)) {
                return errorResponse('invalid_request', `declare the file's byte length with Content-Length or ${FILE_SIZE_HEADER}`, 400);
            }
            const retention = url.searchParams.has('retention') ? FileRetentionRequest.parse(JSON.parse(url.searchParams.get('retention')!)) : undefined;
            const onReserved = async () => {
                if (retention?.mode === 'temporary' && options.scheduler) {
                    await (options.executor ?? directExecutor()).run(null, false, async () => options.scheduler!.plan(await service.nextWakeAt()));
                }
            };
            return json({file: await service.uploadFileStream(roomId, credential, {name, mediaType: request.headers.get('content-type') ?? '', size: Number(declared), body: request.body, signal: request.signal, onReserved, ...(retention ? {retention} : {})}, (action) => (options.executor ?? directExecutor()).run(roomId, true, action))}, 201);
        }
        case 'GET files': {
            if (!segments[4]) {
                return json(await service.listFiles(roomId, credential));
            }
            const {file, body} = await service.downloadFileStream(roomId, credential, FileId.parse(segments[4]));
            // Always a download, never something a browser would render or run: the name and type came from another participant.
            return new Response(body, {status: 200, headers: {'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'content-length': String(file.size), 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store', 'pairlobby-file-sha256': file.sha256, ...(file.retention?.mode === 'until-received' ? {'pairlobby-file-receipt': 'required'} : {}), [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION)}});
        }
        case 'DELETE files': {
            if (segments.length !== 5) {
                return errorResponse('invalid_request', 'Name the file to delete', 400);
            }
            return json(await service.deleteFile(roomId, credential, FileId.parse(segments[4])));
        }
        case 'GET events': {
            const query = ReadEventsQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
            return json(await service.read(roomId, credential, query.after, query.limit, query.receiptsAfter, query.stateAfter === undefined ? undefined : {stateAfter: query.stateAfter, snapshotAfter: query.snapshotAfter}));
        }
        case 'POST receipts':
            return json(await service.receipt(roomId, credential, ReceiptRequest.parse(await request.json()).throughSeq));
        case 'POST events': {
            const input = SendEventRequest.parse(await request.json());
            const result = await service.send(roomId, credential, input);
            return json(result, result.deduplicated ? 200 : 201);
        }
        case 'POST control': {
            const input = ControlRequest.parse(await request.json());
            if (input.interrupt) {
                if (!input.paused) {
                    return errorResponse('invalid_request', 'an interrupt also pauses; send paused: true', 400);
                }
                const result = await service.interrupt(roomId, credential, input.targetParticipantId);
                return json({revision: result.event.type === 'control.pause' ? result.event.payload.revision : 0, event: result.event, fenced: result.fenced});
            }
            const event = await service.control(roomId, credential, input.targetParticipantId, input.paused);
            return json({revision: event.type === 'control.pause' || event.type === 'control.resume' ? event.payload.revision : 0, event});
        }
        case 'POST name': {
            const {name} = RenameRoomRequest.parse(await request.json());
            return json({event: await service.rename(roomId, credential, name)});
        }
        case 'POST lock': {
            const {locked} = SetLockedRequest.parse(await request.json());
            return json({event: await service.setLocked(roomId, credential, locked)});
        }
        case 'POST participants': {
            if (segments.length === 6 && segments[5] === 'role') {
                const {role} = SetRoleRequest.parse(await request.json());
                return json(await service.setRole(roomId, credential, segments[4]!, role));
            }
            if (segments.length === 6 && segments[5] === 'permissions') {
                const {permissions} = SetPermissionsRequest.parse(await request.json());
                return json(await service.setParticipantPermissions(roomId, credential, segments[4]!, permissions));
            }
            if (segments.length !== 6 || segments[5] !== 'mute') {
                return errorResponse('invalid_request', 'unknown participant operation', 404);
            }
            const {muted} = SetMutedRequest.parse(await request.json());
            return json({event: await service.setMuted(roomId, credential, segments[4]!, muted)});
        }
        case 'POST permissions': {
            const {permissions} = SetPermissionsRequest.parse(await request.json());
            return json(await service.setRoomPermissions(roomId, credential, permissions));
        }
        case 'POST access': {
            const {joinPolicy} = SetAccessRequest.parse(await request.json());
            return json({event: await service.setJoinPolicy(roomId, credential, joinPolicy)});
        }
        case 'POST local-access': {
            const {localJoin} = SetLocalJoinRequest.parse(await request.json());
            return json({event: await service.setLocalJoin(roomId, credential, localJoin)});
        }
        case 'POST type': {
            const {type} = SetRoomTypeRequest.parse(await request.json());
            return json({event: await service.setRoomType(roomId, credential, type)});
        }
        case 'PUT visibility': {
            const {visibility} = SetVisibilityRequest.parse(await request.json());
            return json({event: await service.setVisibility(roomId, credential, visibility)});
        }
        case 'POST auto-close': {
            const {autoClose} = SetAutoCloseRequest.parse(await request.json());
            return json({event: await service.setAutoClose(roomId, credential, autoClose)});
        }
        case 'POST invite-role': {
            const {inviteRole} = SetInviteRoleRequest.parse(await request.json());
            return json({event: await service.setInviteRole(roomId, credential, inviteRole)});
        }
        case 'POST expiry': {
            const {expiresAt} = SetExpiryRequest.parse(await request.json());
            return json({event: await service.setExpiry(roomId, credential, expiresAt)});
        }
        case 'POST close':
            return json({event: await service.close(roomId, credential)});
        case 'POST move': {
            if (segments[4] === 'prepare') {
                return json(await service.prepareMove(roomId, credential));
            }
            if (segments[4] === 'abort') {
                await service.abortMove(roomId, credential);
                return json({aborted: true});
            }
            if (segments[4] === 'commit') {
                const {movedTo} = MoveCommitRequest.parse(await request.json());
                return json({event: await service.commitMove(roomId, credential, movedTo)});
            }
            return errorResponse('invalid_request', 'unknown move operation', 404);
        }
        case 'GET move':
            if (segments[4] !== 'transfer') {
                return errorResponse('invalid_request', 'unknown move operation', 404);
            }
            return service.moveTransfer(roomId, credential);
        case 'POST leave':
            return json({event: await service.leave(roomId, credential)});
        case 'GET export':
            return service.exportStream(roomId, credential, url.searchParams.get('format') === 'ndjson' ? 'ndjson' : 'json');
        case 'DELETE participants': {
            const participantId = segments[4];
            if (!participantId) {
                return errorResponse('invalid_request', 'no participant named', 400);
            }
            return json({event: await service.revoke(roomId, credential, participantId)});
        }
        default:
            return errorResponse('invalid_request', 'unknown path', 404);
    }
}

/** Refuses a request declaring another protocol version, before anything else looks at it. Null when it may go on. */
export function protocolVersionRefusal(request: Request): Response | null {
    const declared = request.headers.get(PROTOCOL_VERSION_HEADER);
    return declared !== null && declared !== String(PROTOCOL_VERSION) ? errorResponse('protocol_version_unsupported', `this server speaks protocol version ${PROTOCOL_VERSION}`, 400) : null;
}

function checkHeaders(request: Request, options: RelayOptions): Response | null {
    const refused = protocolVersionRefusal(request);
    if (refused) {
        return refused;
    }
    const origin = request.headers.get('origin');
    if (origin !== null && !(options.allowedOrigins ?? []).includes(origin)) {
        return errorResponse('unauthorized', 'this origin may not call this server', 401);
    }
    const host = request.headers.get('host');
    const allowedHosts = options.allowedHosts;
    if (allowedHosts && host !== null && !(typeof allowedHosts === 'function' ? allowedHosts(host) : allowedHosts.includes(host))) {
        return errorResponse('unauthorized', 'unexpected host header', 401);
    }
    return null;
}

function bearer(request: Request): string {
    const header = request.headers.get('authorization') ?? '';
    const match = /^Bearer (.+)$/.exec(header);
    if (!match) {
        throw new ProtocolError('unauthorized', 'a bearer credential is required');
    }
    return match[1]!;
}

async function readOptionalJson(request: Request): Promise<unknown> {
    const text = await request.text();
    return text.length === 0 ? {} : JSON.parse(text);
}

function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {status, headers: JSON_HEADERS});
}

function errorResponse(code: ErrorCode, message: string, status: number, details: Record<string, unknown> = {}): Response {
    return new Response(JSON.stringify({error: {code, message, ...details}}), {status, headers: JSON_HEADERS});
}

function isSchemaError(error: unknown): boolean {
    return typeof error === 'object' && error !== null && (error as {name?: string}).name === 'ZodError';
}
