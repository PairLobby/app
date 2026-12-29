import {setTimeout as sleep} from 'node:timers/promises';
import {PairLobbyClient} from '@pairlobby/client';
import {ProtocolError} from '@pairlobby/protocol';
import type {RoomSnapshot} from '@pairlobby/protocol';

type ReceiverStartup = {
    serverUrl: string;
    roomId: string;
    credential: string;
    signal: AbortSignal;
    reconnecting: () => void;
};

export function retryableStartup(error: unknown): boolean {
    if (!(error instanceof ProtocolError)) {
        // A response can lose its connection after fetch returned the headers.
        if (error instanceof TypeError && error.cause instanceof Error && 'code' in error.cause) {
            return ['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_SOCKET', 'UND_ERR_BODY_TIMEOUT'].includes(String(error.cause.code));
        }
        return error instanceof DOMException && error.name === 'TimeoutError';
    }
    if (error.code === 'server_unavailable') {
        return !error.message.includes('certificate is not trusted');
    }
    return error.code === 'rate_limited' || error.code === 'room_moving';
}

/** Wait for the first usable snapshot before starting the live transport or dispatching a turn. */
export async function initialReceiverSnapshot({serverUrl, roomId, credential, signal, reconnecting}: ReceiverStartup): Promise<RoomSnapshot | undefined> {
    let delay = 500;
    while (!signal.aborted) {
        const attempt = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
        const client = new PairLobbyClient(serverUrl, undefined, attempt);
        try {
            return await client.snapshot(roomId, credential);
        } catch (error) {
            if (signal.aborted) {
                return undefined;
            }
            if (!attempt.aborted && !retryableStartup(error)) {
                throw error;
            }

            reconnecting();
            const hint = error instanceof ProtocolError ? error.details.retryAfterMs : undefined;
            const minimum = typeof hint === 'number' && Number.isFinite(hint) ? Math.min(hint, 300_000) : 0;
            try {
                await sleep(Math.max(delay, minimum), undefined, {signal});
            } catch (reason) {
                if (!signal.aborted) {
                    throw reason;
                }
            }
            delay = Math.min(10_000, delay * 2);
        }
    }
    return undefined;
}
