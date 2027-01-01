//! Finding the relay behind a bare invite code, so `pairlobby join K7MP-4QWX`
//! works on another device without `--server`.
//!
//! An invite code means something only to the relay that issued it. This asks the
//! relays this device can see: its own, those announced on the local network over
//! mDNS, and the online devices on its tailnet at the default port. Each is sent
//! only the first digits of the code's digest (`inviteProbe`), never the code, so
//! a relay that is not the right one learns too little to use it. The code itself
//! goes only to the one relay that recognizes it; when several claim it, nothing is
//! sent and the person picks with --server.

import type {InviteProbeResult} from '@pairlobby/client';
import {inviteProbe, normalizeInviteCode} from '@pairlobby/protocol';
import type {LocalRoom} from '@pairlobby/protocol';

import {DEFAULT_LOCAL_SERVER, DEFAULT_RELAY_PORT, UsageError} from './context.js';
import {probeRelayForInvite, relayLocalRooms} from './relay-probe.js';
import {tailscaleView} from './tailscale.js';

export type RelayCandidate = {
    url: string;
    /** Where it was found, for messages: a device name or "local network". */
    label: string;
};

/** Every source takes an optional signal: aborting it abandons the search without waiting on the network. */
export type DiscoveryDeps = {
    local: string;
    /** Relays announced on the local network. */
    lan: (signal?: AbortSignal) => Promise<RelayCandidate[]>;
    /** Relays that may be listening on tailnet devices. */
    tailnet: (signal?: AbortSignal) => Promise<RelayCandidate[]>;
    probe: (url: string, probe: string, signal?: AbortSignal) => Promise<InviteProbeResult>;
};

export const DEFAULT_DISCOVERY: DiscoveryDeps = {
    local: DEFAULT_LOCAL_SERVER,
    lan: async (signal) => {
        // Loaded on demand like `serve` does, so ordinary commands never load the relay's SQLite.
        const {browseRelays} = await import('@pairlobby/local-server');
        return (await browseRelays(1500, signal)).map((url) => ({url, label: 'local network'}));
    },
    tailnet: async (signal) => {
        const view = await tailscaleView(2000, signal);
        if (!view) {
            return [];
        }
        // IPv4 only: a bracketed IPv6 URL works too, but one address per device is enough.
        return view.peers.filter((peer) => peer.online).flatMap((peer) => peer.addresses.filter((address) => address.includes('.')).slice(0, 1).map((address) => ({url: `http://${address}:${DEFAULT_RELAY_PORT}`, label: peer.name})));
    },
    probe: probeRelayForInvite,
};

/** The relay that issued `code`, or a UsageError that says what was searched. */
export async function findRelayForInvite(code: string, deps: DiscoveryDeps = DEFAULT_DISCOVERY): Promise<string> {
    const normalized = normalizeInviteCode(code);
    if (!normalized) {
        // Not a code at all: let this device's relay give the usual error.
        return deps.local;
    }
    const probe = await inviteProbe(normalized);
    const [local, lan, tailnet] = await Promise.all([deps.probe(deps.local, probe), deps.lan(), deps.tailnet()]);
    if (local === 'known') {
        return deps.local;
    }
    const candidates = [...new Map([...lan, ...tailnet].map((candidate) => [candidate.url, candidate])).values()];
    const results = await Promise.all(candidates.map(async (candidate) => ({...candidate, result: await deps.probe(candidate.url, probe)})));
    const known = results.filter((candidate) => candidate.result === 'known');
    if (known.length === 1) {
        return known[0]!.url;
    }
    if (known.length > 1) {
        throw new UsageError(`more than one relay could have issued ${code}, so the code was not sent to any:\n${known.map((candidate) => `  pairlobby join ${code} --server ${candidate.url}   (${candidate.label})`).join('\n')}\nAsk whoever invited you which one, and pick it with --server.`);
    }
    // A relay from before invite probes cannot say; this device's own is the old default.
    if (local === 'unsupported') {
        return deps.local;
    }
    const answered = results.filter((candidate) => candidate.result !== 'unreachable');
    const searched = [`this device${local === 'unreachable' ? ' (no relay running)' : ''}`, `${lan.length} on the local network`, `${tailnet.length} Tailscale device(s), ${answered.filter((candidate) => tailnet.some((peer) => peer.url === candidate.url)).length} with a relay`];
    throw new UsageError(`no relay this device can see issued ${code} (searched ${searched.join(', ')}).\nIf you meant a room name, use pairlobby join local <name>. For an invite, ask for the full join command with --server. A relay is found automatically only when its owner shares it (pairlobby settings network-sharing) on port ${DEFAULT_RELAY_PORT} or on the local network.`);
}

export type LocalRoomMatch = RelayCandidate & {room: LocalRoom};

/** No room was found. Distinguish this from an ambiguous name or a refused join. */
export class NoLocalRoomError extends UsageError {}

export type LocalRoomDeps = Omit<DiscoveryDeps, 'probe'> & {
    /** Rooms open to the local network on one relay with this name; null when it cannot say. */
    lookup: (url: string, name?: string, signal?: AbortSignal) => Promise<LocalRoom[] | null>;
    /** Relays asked as well as those found on the network: the saved endpoint's, which may be anywhere. */
    saved?: RelayCandidate[];
    /** The logged-in account's relay on a hosted service, which only the service can name, so it is asked for when needed. */
    account?: (signal?: AbortSignal) => Promise<RelayCandidate[]>;
};

/**
 * Every room open to the local network on the relays this device can see, for the
 * room list. A relay reached by two addresses reports a room once; `known` leaves
 * out rooms already saved here. Relays that predate listing are skipped.
 */
export async function listLocalRooms(known: ReadonlySet<string> = new Set(), deps: LocalRoomDeps = DEFAULT_LOCAL_ROOMS, signal?: AbortSignal): Promise<LocalRoomMatch[]> {
    const candidates = [{url: deps.local, label: 'this device'}, ...(deps.saved ?? []), ...(await Promise.all([deps.lan(signal), deps.tailnet(signal), deps.account?.(signal) ?? []])).flat()];
    const unique = [...new Map(candidates.map((candidate) => [candidate.url, candidate])).values()];
    const answers = await Promise.all(unique.map(async (candidate) => ({...candidate, rooms: await deps.lookup(candidate.url, undefined, signal)})));
    const found = new Map<string, LocalRoomMatch>();
    for (const answer of answers) {
        for (const room of answer.rooms ?? []) {
            if (!known.has(room.roomId) && !found.has(room.roomId)) {
                found.set(room.roomId, {url: answer.url, label: answer.label, room});
            }
        }
    }
    return [...found.values()];
}

export const DEFAULT_LOCAL_ROOMS: LocalRoomDeps = {
    local: DEFAULT_DISCOVERY.local,
    lan: DEFAULT_DISCOVERY.lan,
    tailnet: DEFAULT_DISCOVERY.tailnet,
    lookup: relayLocalRooms,
};

/**
 * The one room named `name` that is open to the local network, on this device's
 * relay, a relay announced on the local network, or a tailnet device. Names are not
 * unique, so several matches are listed for the person to pick by room id; one room
 * seen through two addresses of the same relay counts once.
 */
export async function findLocalRoom(name: string, deps: LocalRoomDeps = DEFAULT_LOCAL_ROOMS, only?: string): Promise<LocalRoomMatch> {
    const candidates = only ? [{url: only, label: only}] : [{url: deps.local, label: 'this device'}, ...(deps.saved ?? []), ...(await Promise.all([deps.lan(), deps.tailnet(), deps.account?.() ?? []])).flat()];
    const unique = [...new Map(candidates.map((candidate) => [candidate.url, candidate])).values()];
    const answers = await Promise.all(unique.map(async (candidate) => ({...candidate, rooms: await deps.lookup(candidate.url, name)})));
    // A relay reached by two addresses (this device and its own LAN address) reports the same room twice; keep the first, this device's.
    const found = new Map<string, LocalRoomMatch>();
    for (const answer of answers) {
        for (const room of answer.rooms ?? []) {
            if (!found.has(room.roomId)) {
                found.set(room.roomId, {url: answer.url, label: answer.label, room});
            }
        }
    }
    const matches = [...found.values()];
    if (matches.length === 1) {
        return matches[0]!;
    }
    if (matches.length > 1) {
        throw new UsageError(`more than one room named "${name}" is open to the local network; pick one:\n${matches.map((match) => `  pairlobby join local ${match.room.roomId} --server ${match.url}   (${match.label}, ${match.room.participantCount} in the room, created ${new Date(match.room.createdAt).toLocaleString()})`).join('\n')}`);
    }
    const asked = answers.filter((answer) => answer.rooms !== null).length;
    throw new NoLocalRoomError(`no room named "${name}" is open to the local network on the ${asked} relay(s) that answered${only ? '' : ` (of ${unique.length} this device can see)`}.\nFor a private room, sign in to the account that created it or ask the owner for an invite code. The owner can also open it to everyone with pairlobby open-local <room>.`);
}
