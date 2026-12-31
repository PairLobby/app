//! The login stays at the configured account endpoint. LAN peers see only a
//! short-lived ticket bound to their own relay and the exact request.

import type {LocalStore, NetworkTicketIssuer} from '@pairlobby/client';
import type {ServeOptions} from '@pairlobby/local-server';
import {activeEndpoint, normalizeOrigin, relayBelongs} from './endpoints.js';
import {accountToken, accountTokenFor} from './online.js';
import {relayLocalRooms} from './relay-probe.js';

type TicketRequest = {relayId: string; scope: string; ticket?: string};
type TicketOptions = {signal?: AbortSignal | undefined; unavailable?: () => void};
type VerifyTicket = NonNullable<ServeOptions['verifyNetworkTicket']>;

async function exchange(origin: string, input: TicketRequest, token?: string, signal?: AbortSignal): Promise<string | undefined> {
    const timeout = AbortSignal.timeout(2500);
    try {
        const response = await fetch(origin + '/api/online/network-tickets' + (input.ticket ? '/redeem' : ''), {
            method: 'POST',
            headers: {'content-type': 'application/json', ...(token ? {'x-pairlobby-account-token': token} : {})},
            body: JSON.stringify(input),
            signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
            redirect: 'error'
        });
        if (!response.ok) {
            await response.body?.cancel();
            return undefined;
        }
        const result: unknown = await response.json();
        if (!result || typeof result !== 'object') {
            return undefined;
        }
        const value = input.ticket ? ('subject' in result && result.subject) : ('ticket' in result && result.ticket);
        return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : undefined;
    } catch {
        // An offline account service can never confer access. Ordinary invite codes still work.
        return undefined;
    }
}

export function networkIssuer(store: LocalStore, options: TicketOptions = {}): NetworkTicketIssuer | undefined {
    const endpoint = activeEndpoint(store);
    const token = endpoint.loginMode === 'browser' ? accountToken(store, endpoint) : undefined;
    if (!token) {
        return undefined;
    }
    const origin = normalizeOrigin(endpoint.origin);
    return async (relayId, scope) => {
        const ticket = await exchange(origin, {relayId, scope}, token, options.signal);
        if (!ticket && !options.signal?.aborted) {
            options.unavailable?.();
        }
        return ticket;
    };
}

/** Explicit hosted --server lookups skip account discovery. The configured origin still decides where a login may go. */
export function accountRoomLookup(store: LocalStore): typeof relayLocalRooms {
    const endpoint = activeEndpoint(store);
    return (url, name, signal, token) => {
        const login = token ?? (endpoint.hosted && relayBelongs(endpoint, url) ? accountTokenFor(store, url) : undefined);
        return relayLocalRooms(url, name, signal, login, login ? undefined : networkIssuer(store, {signal}));
    };
}

export function networkVerifier(store: LocalStore): VerifyTicket | undefined {
    const endpoint = activeEndpoint(store);
    if (endpoint.loginMode !== 'browser') {
        return undefined;
    }
    const origin = normalizeOrigin(endpoint.origin);
    return async (relayId, scope, ticket) => (await exchange(origin, {relayId, scope, ticket})) ?? null;
}
