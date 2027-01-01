//! One short question to a relay that may not be there: an HTTP GET that gives up
//! completely when its time is up.
//!
//! `fetch` with a timeout rejects on time, but a connection attempt to a device
//! that silently drops packets (a firewalled machine on the tailnet) stays open for
//! about ten more seconds and keeps the process from exiting. Here the socket is
//! destroyed with the request, so a command that searched the network ends at once.

import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';

import {NETWORK_TICKET_HEADER, PROTOCOL_VERSION, PROTOCOL_VERSION_HEADER, ServerDescription} from '@pairlobby/protocol';
import type {LocalRoom} from '@pairlobby/protocol';
import {networkTicketFor} from '@pairlobby/client';
import type {InviteProbeResult, NetworkTicketIssuer} from '@pairlobby/client';

export type RelayAnswer = {status: number; body: unknown};

const MAX_ANSWER_BYTES = 1024 * 1024;

/** The relay's JSON answer, or null when it cannot be reached in time, was aborted, or did not send JSON. */
export function askRelay(url: string, timeoutMs = 1500, signal?: AbortSignal, headers: Record<string, string> = {}): Promise<RelayAnswer | null> {
    return new Promise((resolve) => {
        if (signal?.aborted) {
            resolve(null);
            return;
        }
        let settled = false;
        const settle = (answer: RelayAnswer | null) => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abandon);
            request.destroy();
            resolve(answer);
        };
        const abandon = () => settle(null);
        let target: URL;
        try {
            target = new URL(url);
        } catch {
            resolve(null);
            return;
        }
        const request = (target.protocol === 'https:' ? httpsRequest : httpRequest)(target, {method: 'GET', headers: {...headers, [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION)}, agent: false}, (response) => {
            const chunks: Buffer[] = [];
            let size = 0;
            response.on('data', (chunk: Buffer) => {
                size += chunk.length;
                if (size > MAX_ANSWER_BYTES) {
                    settle(null);
                    return;
                }
                chunks.push(chunk);
            });
            response.on('error', abandon);
            response.on('end', () => {
                try {
                    settle({status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown});
                } catch {
                    settle(null);
                }
            });
        });
        // One deadline for connecting and answering; destroying the request closes the socket with it.
        const timer = setTimeout(abandon, timeoutMs);
        signal?.addEventListener('abort', abandon, {once: true});
        request.on('error', abandon);
        request.end();
    });
}

/** Whether this relay issued an invite whose digest starts with `probe`; see `inviteProbe`. */
export async function probeRelayForInvite(url: string, probe: string, signal?: AbortSignal): Promise<InviteProbeResult> {
    const answer = await askRelay(`${url}/v1/invites/probe?prefix=${encodeURIComponent(probe)}`, 1500, signal);
    if (!answer) {
        return 'unreachable';
    }
    if (answer.status === 404) {
        return 'unsupported';
    }
    if (answer.status < 200 || answer.status > 299) {
        return 'unreachable';
    }
    return (answer.body as {known?: unknown} | null)?.known === true ? 'known' : 'unknown';
}

/**
 * Rooms on this relay that can be joined by name: those named `name`, or all of
 * them without one. Null when the relay cannot say: unreachable, older than this
 * question, or not letting this device in. `token` is the login for this relay, never another's.
 */
export async function relayLocalRooms(url: string, name?: string, signal?: AbortSignal, token?: string, issue?: NetworkTicketIssuer): Promise<LocalRoom[] | null> {
    const path = `/v1/rooms/local${name === undefined ? '' : `?name=${encodeURIComponent(name)}`}`;
    const headers: Record<string, string> = token ? {'x-pairlobby-account-token': token} : {};
    if (issue && !token) {
        const description = await askRelay(`${url}/v1/server`, 1500, signal);
        if (!description) {
            return null;
        }
        const info = ServerDescription.safeParse(description.body);
        if (description.status === 200 && info.success && !signal?.aborted) {
            const requestUrl = new URL(url + path);
            const ticket = await networkTicketFor(info.data, issue, requestUrl.pathname + requestUrl.search);
            if (ticket) {
                headers[NETWORK_TICKET_HEADER] = ticket;
            }
        }
    }
    let answer = await askRelay(url + path, headers[NETWORK_TICKET_HEADER] ? 3500 : 1500, signal, headers);
    if (headers[NETWORK_TICKET_HEADER] && answer?.status === 401 && !signal?.aborted) {
        // An unavailable account check must not hide rooms already open to the network.
        answer = await askRelay(url + path, 1500, signal);
    }
    if (!answer || answer.status < 200 || answer.status > 299) {
        return null;
    }
    const rooms = (answer.body as {rooms?: unknown} | null)?.rooms;
    return Array.isArray(rooms) ? (rooms as LocalRoom[]) : null;
}
