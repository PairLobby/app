import {expect, test} from 'vitest';
import type {MessageRequest, RequestPage} from '@pairlobby/protocol';

import {MAX_PENDING_REQUESTS, PairLobbyClient} from '../src/client.js';

type PageCall = {after: number; limit: number};

/** A relay holding `total` open requests at seq 1..total, paged the way server-core pages them. */
class StubRelay extends PairLobbyClient {
    readonly calls: PageCall[] = [];

    constructor(private readonly total: number, private readonly stuck = false) {
        super('http://relay.example.com');
    }

    override async requests(_roomId: string, _credential: string, after = 0, limit = 100): Promise<RequestPage> {
        this.calls.push({after, limit});
        const start = this.stuck ? 0 : after;
        const count = Math.min(limit, 500, this.total - start);
        const requests = Array.from({length: count}, (_, index) => ({eventId: `ev_${start + index + 1}`, seq: start + index + 1}) as MessageRequest);
        return {requests, hasMore: start + count < this.total} as RequestPage;
    }
}

test('test_pending_requests_lists_every_open_request_past_the_old_limit', async () => {
    const relay = new StubRelay(2_345);
    const requests = await relay.pendingRequests('rm_x', 'credential');
    expect(requests).toHaveLength(2_345);
    expect(new Set(requests.map((request) => request.seq)).size).toBe(2_345);
    expect(relay.calls).toEqual([0, 500, 1_000, 1_500, 2_000].map((after) => ({after, limit: 500})));
});

test('test_pending_requests_stops_a_relay_whose_pages_never_end', async () => {
    await expect(new StubRelay(1_000, true).pendingRequests('rm_x', 'credential')).rejects.toThrow('request pagination did not advance');
    const endless = new StubRelay(Number.MAX_SAFE_INTEGER);
    await expect(endless.pendingRequests('rm_x', 'credential')).rejects.toThrow(`more than ${MAX_PENDING_REQUESTS} open requests`);
    expect(endless.calls).toHaveLength(MAX_PENDING_REQUESTS / 500);
});
