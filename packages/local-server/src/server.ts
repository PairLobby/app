//! The Node relay: an adapter between `node:http` and the shared kernel (`createRelay`).
//! It supplies short per-room queues for its one store, a timer for auto-close, and what the
//! socket says about each caller; every protocol rule stays in the kernel.

import {createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {hostname, networkInterfaces} from 'node:os';
import {dirname} from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';

import {ChangeNotifier, NotifyingStore, RoomService, createAdmission, createRelay, memoryRateLimiter, queueExecutor, timerScheduler} from '@pairlobby/server-core';
import type {AdmissionLimits, DiscoveryDocument, NetworkTicketVerifier, ObjectStore, Relay, RelayAccount, RelayMember, RequestContext} from '@pairlobby/server-core';
import {ABSOLUTE_MAX_FILE_BYTES, DEFAULT_ROOM_POLICY, ProtocolError} from '@pairlobby/protocol';
import type {ReceiptMode, RoomPolicy} from '@pairlobby/protocol';

import {advertiseRelay, isLocalNetworkAddress, isLoopbackAddress, isTailscaleAddress} from './network.js';
import {RelayMetrics} from './metrics.js';
import {DEFAULT_SLOW_REQUEST_MS, REQUEST_ID_HEADER, isLongPoll, requestIdFor, requestLogLine, shouldLog} from './request-log.js';
import {restoreLatest, startBackups} from './backup.js';
import type {BackupSchedule, BackupScheduleOptions, RestoreResult} from './backup.js';
import type {RequestLogOptions} from './request-log.js';
import type {RelayDiscovery} from './settings.js';
import {MembersFile} from './members.js';
import {SqliteRoomStore} from './sqlite-store.js';

export interface ServeOptions {
    host?: string;
    port?: number;
    dataFile: string;
    /** Origins a browser page may call from. Empty means no browser may call this server at all. */
    allowedOrigins?: string[];
    /** Address to advertise in invitations when the server sits behind Tailscale or another proxy. */
    publicUrl?: string;
    /** A desktop relay can restrict incoming connections to LAN or Tailscale peers. */
    peers?: 'any' | 'tailscale' | 'lan';
    /** Share rooms without also hosting new rooms for every device on the LAN. */
    localCreateOnly?: boolean;
    /** Verify a ticket with this device's configured account service. */
    verifyNetworkTicket?: NetworkTicketVerifier;
    /** More names this server answers to beyond its own addresses and hostname, such as Tailscale MagicDNS names. */
    hostnames?: string[];
    /** Exact `Host` values to accept as well, such as an internal DNS name a load balancer forwards unchanged. */
    allowedHosts?: string[];
    /** Announce this relay on the local network over mDNS, so `pairlobby join <code>` there can find it. */
    advertise?: boolean;
    /** Reported by `GET /v1/server`, so a client can tell which build this relay runs. */
    version?: string;
    /** When set, creating a room needs this token; joining with an invite never does. Read it from the environment, never a command line. */
    createToken?: string;
    /**
     * Personal tokens: the members file, reread when it changes. Each token creates rooms like the
     * create token, logs in as its member, and names that member on the rooms they create and join.
     */
    members?: {file: string; log?: (line: string) => void; reloadMs?: number};
    /** False when the create token no longer logs people in, beside personal tokens. */
    teamTokenLogin?: boolean;
    /**
     * The header a load balancer in front of this relay puts the caller's address in, such as
     * `x-forwarded-for`. Only set it when every request comes through that proxy: a caller
     * reaching the relay directly could write the header themselves.
     */
    trustedProxyHeader?: string;
    /**
     * Treat every caller that reaches this relay through its proxy as being on the local network, so rooms
     * opened to the network can be found and joined by name. Only for a proxy that is itself the access gate.
     */
    proxyIsAccessGate?: boolean;
    /** Rate limits on creating rooms and redeeming invites; callers on this device are exempt unless the relay is behind a proxy. */
    limits?: Partial<AdmissionLimits>;
    /** Caps for rooms created from now on, over the built-in defaults; rooms that already exist keep theirs. */
    roomLimits?: Partial<RoomPolicy>;
    /**
     * Serve `GET /.well-known/pairlobby.json`, and with `loginMode: 'token'` (which needs
     * `createToken` or `members`) the token check `GET /api/online/account`. Absent serves neither.
     */
    discovery?: RelayDiscovery;
    /** How plain receipts are kept: `both` (default) until every client in use reads watermarks, then `watermark`. */
    receiptMode?: ReceiptMode;
    /** One JSON line per request for a log collector; absent logs nothing. */
    requestLog?: RequestLogOptions;
    /** Serves `GET /metrics` to callers sending `Authorization: Bearer <token>`; absent, there is no metrics endpoint. */
    metricsToken?: string;
    /** Copies the database while it runs and once more on close; on a disk with no database, the newest copy is restored first unless `restore` is false. */
    backup?: BackupScheduleOptions & {restore?: boolean};
    /** Keeps attached files' bytes in an object store; the database keeps their records. */
    fileObjects?: FileObjectsOptions;
}

/** `sweepMs` is how often objects of removed files and abandoned uploads are deleted. */
export type FileObjectsOptions = {objects: ObjectStore; sweepMs?: number; log?: (line: string) => void};

export interface RunningServer {
    url: string;
    /** Addresses other devices can join through; empty when the server only listens on this device. */
    shareUrls: string[];
    /** Whether `pairlobby join <code>` on another device can find this server without --server. */
    discoverable: boolean;
    host: string;
    port: number;
    dataFile: string;
    /** What happened to the backup on start, when backups are on. */
    restore?: RestoreResult;
    /** Rereads the members file now, as on `SIGHUP`; nothing when there is none. */
    reloadMembers(): void;
    close(): Promise<void>;
}

/** Non-file endpoints retain the smaller bound; the file-upload route may use the explicit file ceiling. */
const DEFAULT_MAX_REQUEST_BYTES = 32 * 1024 * 1024;

class RequestBodyTooLarge extends ProtocolError {
    constructor() {
        super('payload_too_large', 'this request is larger than the relay accepts');
    }
}
type StreamingRequestInit = RequestInit & {duplex?: 'half'};

function requestBodyLimit(incoming: IncomingMessage): number {
    const path = (incoming.url ?? '').split('?', 1)[0];
    return incoming.method === 'POST' && /^\/v1\/rooms\/[^/]+\/files$/.test(path ?? '') ? ABSOLUTE_MAX_FILE_BYTES : DEFAULT_MAX_REQUEST_BYTES;
}

/** The discovery document: `relays` empty means "this origin", and `features` are only what this relay really has. */
function discoveryDocument(settings: RelayDiscovery, publicUrl: string | undefined, files: boolean, members: boolean): DiscoveryDocument {
    return {
        version: 1,
        ...(settings.name ? {name: settings.name} : {}),
        login: settings.loginMode === 'token' ? {mode: 'token', ...(settings.loginHelp ? {tokenHelp: settings.loginHelp} : {}), verify: '/api/online/account', ...(members ? {members: true} : {})} : {mode: 'none'},
        relays: publicUrl ? [publicUrl] : [],
        features: ['message-stages', ...(files ? ['files'] : [])],
        ...(settings.supportUrl ? {support: settings.supportUrl} : {})
    };
}

/** How often the relay deletes listings whose room or agent is gone; readers skip them already. */
const DIRECTORY_SWEEP_MS = 60 * 60_000;
const OBJECT_SWEEP_MS = 10 * 60_000;

/** The port a relay listens on unless told otherwise, and the one other devices try when searching a tailnet. */
export const DEFAULT_PORT = 8790;

export async function startServer(options: ServeOptions): Promise<RunningServer> {
    mkdirSync(dirname(options.dataFile), {recursive: true});
    const backup = options.backup;
    // Starting empty while the rooms sit in an unreachable backup would bury them under new copies.
    const restore = backup && backup.restore !== false ? await restoreLatest({target: backup.target, dataFile: options.dataFile, ...(backup.log ? {log: backup.log} : {})}).catch((error: unknown) => {
        throw new Error(`could not restore the rooms from ${backup.target.description}: ${error instanceof Error ? error.message : String(error)}. Fix access to it, or start with --no-restore to begin empty.`);
    }) : undefined;
    return listen(options, restore);
}

function listen(options: ServeOptions, restore: RestoreResult | undefined): Promise<RunningServer> {
    const host = options.host ?? '127.0.0.1';
    const port = options.port ?? DEFAULT_PORT;
    const store = new SqliteRoomStore(options.dataFile, options.fileObjects ? {objects: options.fileObjects.objects} : {});
    // Every write goes through this one process, so it can wake the reads waiting on a room.
    const changes = new ChangeNotifier();
    const service = new RoomService(new NotifyingStore(store, changes), undefined, undefined, {...DEFAULT_ROOM_POLICY, ...options.roomLimits}, {...(options.receiptMode ? {receiptMode: options.receiptMode} : {}), memberDefault: store.directory.memberDefault});

    // Loopback is not authentication: a page in the user's browser can reach it too.
    // Host is pinned to defeat DNS rebinding, and an unexpected Origin is refused.
    // A server listening on every interface also answers to this machine's own
    // addresses and names; a rebinding attack needs a name the attacker controls.
    const allowedHosts: string[] = [...(options.allowedHosts ?? [])];
    if (options.publicUrl) {
        allowedHosts.push(new URL(options.publicUrl).host);
    }
    const wildcard = isWildcard(host);
    let boundPort = port;
    const peers = options.peers ?? 'any';
    const extraNames = (options.hostnames ?? []).map((name) => name.toLowerCase());
    const acceptHost = (value: string) => allowedHosts.includes(value) || (!isLoopback(host) && isOwnHost(value, boundPort, extraNames));
    // Found by mDNS when advertised, or by a tailnet device trying the default port on this one's Tailscale address.
    // Behind a proxy every caller arrives from the proxy's address, which looks local, so the
    // socket can no longer vouch that a caller is on this network.
    const behindProxy = Boolean(options.publicUrl || options.trustedProxyHeader);
    if (options.proxyIsAccessGate && !behindProxy) {
        throw new Error('proxyIsAccessGate needs publicUrl or trustedProxyHeader: it says the proxy in front of the relay lets only the right callers through');
    }
    const discoverable = () => !behindProxy && !isLoopback(host) && (options.advertise === true || (boundPort === DEFAULT_PORT && (wildcard || isTailscaleAddress(host))));
    const serverInfo = () => ({shareUrls: shareUrls(host, boundPort, options.publicUrl, peers), discoverable: discoverable(), ...(options.version ? {version: options.version} : {})});
    const inviteProbe = async (prefix: string) => store.hasInviteDigestPrefix(prefix);
    const peerIsLocal = (_request: Request, context: RequestContext) => isLocalNetworkAddress(context.peerAddress ?? '');
    // On a relay with personal tokens, a room is listed only to the members who see it.
    const localRooms = async (name?: string, member?: RelayMember | null, networkAccount?: string) => {
        const rooms = store.localJoinRooms(name, Date.now(), networkAccount);
        const seen = await Promise.all(rooms.map(async (room) => {
            const record = (await store.roomHead(room.roomId))?.room;
            return record !== undefined && service.sees(record, member?.handle);
        }));
        return rooms.filter((_, index) => seen[index]);
    };
    const exempt = (_request: Request, context: RequestContext) => !behindProxy && isLoopbackAddress(context.peerAddress ?? '');
    if (options.discovery?.loginMode === 'token' && !options.createToken && !options.members) {
        throw new Error('token-mode login needs a create token or a members file: they are the tokens people log in with');
    }
    if (options.members && options.discovery?.loginMode !== 'token') {
        throw new Error('a members file needs token-mode login: it is how people log in with their own tokens');
    }
    const members = options.members ? new MembersFile({path: options.members.file, ...(options.members.log ? {log: options.members.log} : {}), ...(options.members.reloadMs ? {reloadMs: options.members.reloadMs} : {})}) : null;
    const admission = createAdmission({...(options.createToken ? {createToken: options.createToken} : {}), ...(members ? {members: members.lookup} : {}), ...(options.teamTokenLogin === false ? {teamTokenLogin: false} : {}), limiter: memoryRateLimiter(), ...(options.limits ? {limits: options.limits} : {}), ...(options.trustedProxyHeader ? {trustedProxyHeader: options.trustedProxyHeader} : {}), exempt});
    const discovery = options.discovery ? discoveryDocument(options.discovery, options.publicUrl, store.files !== undefined, members !== null) : undefined;
    // The room address a login leads to: the advertised one, else the address the caller used.
    const accountCheck = options.discovery?.loginMode === 'token' ? (request: Request, member: RelayMember | null): RelayAccount => {
        const account = {email: null, name: options.discovery?.name ?? null, server: options.publicUrl ?? new URL(request.url).origin};
        return member ? {...account, userId: `member:${member.handle}`, handle: member.handle} : {...account, userId: 'team', handle: null};
    } : undefined;
    // Short per-room queues preserve local order; atomic state revisions guard independent writers as well.
    const executor = queueExecutor();
    // One timer for the whole relay, aimed at the earliest auto-close deadline; every write plans it again.
    const scheduler = timerScheduler(() => void relay.tick('auto-close'));
    const networkAccounts = options.verifyNetworkTicket && !behindProxy && !members ? {relayId: store.networkRelayId(), verify: options.verifyNetworkTicket} : undefined;
    const mayCreate = (context: RequestContext) => !behindProxy && isLoopbackAddress(context.peerAddress ?? '');
    const relay: Relay = createRelay({...(networkAccounts ? {networkAccounts} : {}), ...(options.localCreateOnly ? {mayCreate} : {}), service, executor, scheduler, behindProxy, ...(options.proxyIsAccessGate ? {proxyIsAccessGate: true} : {}), allowedOrigins: options.allowedOrigins ?? [], allowedHosts: acceptHost, serverInfo, changes, inviteProbe, peerIsLocal, localRooms, admission, directory: store.directory, ...(members ? {memberByHandle: members.byHandle} : {}), ...(discovery ? {discovery: () => discovery} : {}), ...(accountCheck ? {accountCheck} : {})});
    void relay.tick('auto-close');
    const sweep = members ? setInterval(() => void relay.tick('directory-sweep').catch(() => {}), DIRECTORY_SWEEP_MS) : undefined;
    sweep?.unref();
    const fileObjects = options.fileObjects;
    const sweepObjects = () => void store.sweepObjects().then((result) => {
        if (result.failed) {
            fileObjects?.log?.(JSON.stringify({level: 'warn', event: 'object-sweep', deleted: result.deleted, failed: result.failed, error: result.error}));
        }
    }, () => {});
    const objectSweep = fileObjects ? setInterval(sweepObjects, fileObjects.sweepMs ?? OBJECT_SWEEP_MS) : undefined;
    objectSweep?.unref();
    if (fileObjects) {
        sweepObjects();
    }

    const health = JSON.stringify({service: 'pairlobby-relay', ready: true, ...(options.version ? {version: options.version} : {})});
    const metrics = new RelayMetrics();
    let draining = false;
    // Ready while the relay takes requests and its database answers; a load balancer stops sending work otherwise.
    const notReady = (): string | null => {
        if (draining) {
            return 'shutting down';
        }
        try {
            store.changeCount();
            return null;
        } catch {
            return 'the database does not answer';
        }
    };
    const plain = (outgoing: ServerResponse, status: number, type: string, body: string) => {
        outgoing.writeHead(status, {'content-type': type, 'cache-control': 'no-store'});
        outgoing.end(body);
    };
    const server = createHttpServer((incoming, outgoing) => {
        // Answered before the Host check and the write queue: a load balancer probes by address, and a busy relay is still alive.
        const path = (incoming.url ?? '').split('?', 1)[0];
        if (incoming.method === 'GET' && path === '/health') {
            plain(outgoing, 200, 'application/json', health);
            return;
        }
        if (incoming.method === 'GET' && path === '/ready') {
            const reason = notReady();
            plain(outgoing, reason ? 503 : 200, 'application/json', JSON.stringify({service: 'pairlobby-relay', ready: reason === null, ...(reason ? {reason} : {})}));
            return;
        }
        if (incoming.method === 'GET' && path === '/metrics' && options.metricsToken) {
            if (!bearerMatches(incoming.headers.authorization, options.metricsToken)) {
                plain(outgoing, 401, 'application/json', JSON.stringify({error: {code: 'unauthorized', message: 'send the metrics token as Authorization: Bearer <token>'}}));
                return;
            }
            plain(outgoing, 200, 'text/plain; version=0.0.4; charset=utf-8', metrics.render({ready: notReady() === null, version: options.version}));
            return;
        }
        void respond(relay, incoming, outgoing, `http://${incoming.headers.host ?? `${host}:${port}`}`, options.requestLog, metrics);
    });
    // Enforced on the connection, before any request is read: the bind address alone
    // cannot say "Tailscale only" when the Tailscale address may not exist yet at boot.
    server.on('connection', (socket) => {
        if (!peerAllowed(peers, socket.remoteAddress ?? '')) {
            socket.destroy();
        }
    });
    let stopAdvertising = () => {};
    let backups: BackupSchedule | null = null;

    return new Promise<RunningServer>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
            server.removeListener('error', reject);
            // Port 0 asks the OS to choose, so the bound port is the only truthful one to report.
            const address = server.address();
            boundPort = typeof address === 'object' && address !== null ? address.port : port;
            allowedHosts.push(`${host}:${boundPort}`, `localhost:${boundPort}`, `127.0.0.1:${boundPort}`);
            if (options.advertise && !isLoopback(host)) {
                stopAdvertising = advertiseRelay(boundPort, peers === 'lan');
            }
            backups = options.backup ? startBackups({...options.backup, source: store, dataFile: options.dataFile}) : null;
            members?.start();
            resolve({
                url: options.publicUrl ?? `http://${wildcard ? '127.0.0.1' : host}:${boundPort}`,
                shareUrls: shareUrls(host, boundPort, options.publicUrl, peers),
                discoverable: discoverable(),
                host,
                port: boundPort,
                dataFile: options.dataFile,
                ...(restore ? {restore} : {}),
                reloadMembers: () => members?.reload(true),
                close: () => {
                    draining = true;
                    members?.stop();
                    clearInterval(sweep);
                    clearInterval(objectSweep);
                    scheduler.stop();
                    changes.close();
                    stopAdvertising();
                    return executor.idle().then(() => shutdown(server, store, backups));
                }
            });
        });
    });
}

function isWildcard(host: string): boolean {
    return host === '0.0.0.0' || host === '::';
}

function isLoopback(host: string): boolean {
    return ['127.0.0.1', 'localhost', '::1'].includes(host);
}

/** Names and addresses that belong to this machine right now; interfaces come and go with Wi-Fi and DHCP. */
function ownHostnames(): Set<string> {
    const names = new Set<string>();
    for (const addresses of Object.values(networkInterfaces())) {
        for (const address of addresses ?? []) {
            names.add(address.family === 'IPv6' ? `[${address.address.toLowerCase()}]` : address.address);
        }
    }
    const machine = hostname().toLowerCase();
    names.add(machine);
    names.add(machine.endsWith('.local') ? machine.slice(0, -'.local'.length) : `${machine}.local`);
    return names;
}

/** Whether a connection from `address` may reach a relay limited to `peers`. */
export function peerAllowed(peers: NonNullable<ServeOptions['peers']>, address: string): boolean {
    if (peers === 'lan') {
        return isLocalNetworkAddress(address);
    }
    return peers === 'any' || isLoopbackAddress(address) || isTailscaleAddress(address);
}

function isOwnHost(value: string, port: number, extraNames: string[]): boolean {
    let parsed: URL;
    try {
        parsed = new URL(`http://${value}`);
    } catch {
        return false;
    }
    const name = parsed.hostname.toLowerCase();
    return (parsed.port === '' ? 80 : Number(parsed.port)) === port && (ownHostnames().has(name) || extraNames.includes(name));
}

function shareUrls(host: string, port: number, publicUrl: string | undefined, peers: NonNullable<ServeOptions['peers']>): string[] {
    if (publicUrl) {
        return [publicUrl.replace(/\/+$/, '')];
    }
    if (isLoopback(host)) {
        return [];
    }
    if (!isWildcard(host)) {
        return [`http://${host.includes(':') ? `[${host}]` : host}:${port}`];
    }
    // IPv4 only: link-local IPv6 needs a zone id that another device cannot use as written.
    const urls: string[] = [];
    for (const addresses of Object.values(networkInterfaces())) {
        for (const address of addresses ?? []) {
            if (address.family === 'IPv4' && !address.internal && peerAllowed(peers, address.address)) {
                urls.push(`http://${address.address}:${port}`);
            }
        }
    }
    return urls;
}

async function respond(relay: Relay, incoming: IncomingMessage, outgoing: ServerResponse, origin: string, log: RequestLogOptions | undefined, metrics: RelayMetrics): Promise<void> {
    const started = Date.now();
    const requestId = requestIdFor(typeof incoming.headers[REQUEST_ID_HEADER] === 'string' ? incoming.headers[REQUEST_ID_HEADER] : null);
    const bodyLimit = requestBodyLimit(incoming);
    const method = incoming.method ?? 'GET';
    const longPoll = isLongPoll(incoming.url ?? '/');
    const disconnected = new AbortController();
    // The status sent, or null when the caller left first; recorded once, however the request ends.
    let sent: number | null = null;
    metrics.begin();
    incoming.once('aborted', () => {
        disconnected.abort();
        // Expiring a streaming upload can cancel its input before a response exists.
        // Close the response side as well so the uploader does not wait for its HTTP timeout.
        outgoing.destroy();
    });
    outgoing.once('close', () => {
        if (!outgoing.writableEnded) {
            disconnected.abort();
        }
    });
    const finish = (status: number, headers: Record<string, string>, body?: Buffer | string) => {
        outgoing.writeHead(status, {...headers, [REQUEST_ID_HEADER]: requestId});
        outgoing.end(body);
        sent = status;
    };
    const tooLarge = () => finish(413, {'content-type': 'application/json', connection: 'close'}, JSON.stringify({error: {code: 'payload_too_large', message: 'this request is larger than the relay accepts'}}));
    try {
        if (Number(incoming.headers['content-length'] ?? 0) > bodyLimit) {
            tooLarge();
            return;
        }
        const request = await toRequest(incoming, origin, bodyLimit, disconnected.signal);
        // Read off the socket: no header can claim where the connection came from.
        const response = await relay.handle(request, {peerAddress: incoming.socket.remoteAddress ?? ''});
        if (disconnected.signal.aborted) {
            return;
        }
        outgoing.writeHead(response.status, {...Object.fromEntries(response.headers), [REQUEST_ID_HEADER]: requestId});
        if (response.body) {
            await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>), outgoing, {signal: disconnected.signal});
        } else {
            outgoing.end();
        }
        sent = response.status;
    } catch (error) {
        if (disconnected.signal.aborted) {
            return;
        }
        if (outgoing.headersSent) {
            outgoing.destroy(error instanceof Error ? error : undefined);
            return;
        }
        if (error instanceof RequestBodyTooLarge) {
            tooLarge();
            return;
        }
        finish(503, {'content-type': 'application/json'}, JSON.stringify({error: {code: 'server_unavailable', message: 'the server could not complete this request'}}));
    } finally {
        const ms = Date.now() - started;
        const slow = !longPoll && ms >= (log?.slowMs ?? DEFAULT_SLOW_REQUEST_MS);
        metrics.end({method, status: sent, ms, longPoll, slow});
        if (log && sent !== null && shouldLog(log.mode, method, sent, slow)) {
            log.write(requestLogLine({requestId, method, path: (incoming.url ?? '/').split('?', 1)[0]!, status: sent, ms, at: new Date(started), slow}));
        }
    }
}

/** Compares the whole header in constant time, so a wrong token says nothing about the right one. */
function bearerMatches(header: string | undefined, token: string): boolean {
    const offered = Buffer.from(header ?? '');
    const expected = Buffer.from(`Bearer ${token}`);
    return offered.length === expected.length && timingSafeEqual(offered, expected);
}

async function toRequest(incoming: IncomingMessage, origin: string, bodyLimit: number, signal: AbortSignal): Promise<Request> {
    const method = incoming.method ?? 'GET';
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) {
            headers.set(name, Array.isArray(value) ? value.join(', ') : value);
        }
    }
    if (method === 'POST' && new URL(incoming.url ?? '/', origin).pathname.endsWith('/files')) {
        let received = 0;
        const source = Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
        const body = source.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                received += chunk.byteLength;
                if (received > bodyLimit) {
                    throw new RequestBodyTooLarge();
                }
                controller.enqueue(chunk);
            }
        }));
        const init: StreamingRequestInit = {method, headers, signal, body, duplex: 'half'};
        return new Request(new URL(incoming.url ?? '/', origin), init);
    }
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of incoming) {
        received += (chunk as Buffer).byteLength;
        if (received > bodyLimit) {
            throw new RequestBodyTooLarge();
        }
        chunks.push(chunk as Buffer);
    }
    const hasBody = method !== 'GET' && method !== 'HEAD' && chunks.length > 0;
    return new Request(new URL(incoming.url ?? '/', origin), {method, headers, signal, ...(hasBody ? {body: Buffer.concat(chunks)} : {})});
}

/** Stops taking requests, takes the last backup, then closes the database. */
function shutdown(server: Server, store: SqliteRoomStore, backups: BackupSchedule | null): Promise<void> {
    return new Promise((resolve) => {
        server.close(() => {
            void (backups?.stop() ?? Promise.resolve()).finally(() => {
                store.close();
                resolve();
            });
        });
        server.closeAllConnections?.();
    });
}
