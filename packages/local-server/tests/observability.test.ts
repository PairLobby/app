import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {afterEach, beforeEach, describe, expect, test} from 'vitest';

import {RelayMetrics} from '../src/metrics.js';
import {isLongPoll, requestLogLine, shouldLog} from '../src/request-log.js';
import {startServer, type RunningServer} from '../src/server.js';
import {relaySettings} from '../src/settings.js';

const TOKEN = 'metrics-secret';

describe('relay readiness, metrics and slow requests', () => {
    let directory: string;
    let relay: RunningServer;
    let lines: string[];

    beforeEach(async () => {
        directory = mkdtempSync(join(tmpdir(), 'pairlobby-observability-'));
        lines = [];
        relay = await startServer({port: 0, dataFile: join(directory, 'rooms.sqlite'), version: '9.9.9', metricsToken: TOKEN, requestLog: {mode: 'writes', write: (line) => lines.push(line), slowMs: 1}});
    });

    afterEach(async () => {
        await relay.close();
        rmSync(directory, {recursive: true, force: true});
    });

    test('test_long_polls_are_never_timed_or_called_slow', () => {
        expect(isLongPoll('/v1/rooms/rm_x/events?after=3&limit=1&wait=25000')).toBe(true);
        expect(isLongPoll('/v1/rooms/rm_x/events?after=3&wait=0')).toBe(false);
        expect(isLongPoll('/v1/rooms/rm_x/events')).toBe(false);
        expect(shouldLog('writes', 'GET', 200, true)).toBe(true);
        expect(JSON.parse(requestLogLine({requestId: 'r1', method: 'GET', path: '/v1/server', status: 200, ms: 1500, at: new Date(0), slow: true}))).toMatchObject({level: 'warn', event: 'slow-request', route: '/v1/server', ms: 1500});

        const metrics = new RelayMetrics(() => 5000);
        metrics.begin();
        metrics.end({method: 'GET', status: 200, ms: 30_000, longPoll: true, slow: false});
        metrics.begin();
        metrics.end({method: 'POST', status: 201, ms: 20, longPoll: false, slow: false});
        metrics.begin();
        metrics.end({method: 'BREW', status: null, ms: 2, longPoll: false, slow: false});
        const text = metrics.render({ready: true, version: 'a"b'});
        expect(text).toContain('pairlobby_relay_info{version="a\\"b"} 1');
        expect(text).toContain('pairlobby_relay_requests_total{method="GET",status="2xx"} 1');
        expect(text).toContain('pairlobby_relay_requests_total{method="OTHER",status="aborted"} 1');
        expect(text).toContain('pairlobby_relay_long_poll_requests_total 1');
        expect(text).toContain('pairlobby_relay_request_duration_seconds_bucket{le="0.005"} 1');
        expect(text).toContain('pairlobby_relay_request_duration_seconds_bucket{le="0.025"} 2');
        expect(text).toContain('pairlobby_relay_request_duration_seconds_count 2');
        expect(text).toContain('pairlobby_relay_requests_in_flight 0');
    });

    test('test_ready_and_metrics_answer_and_metrics_need_the_token', async () => {
        const ready = await fetch(`${relay.url}/ready`);
        expect(ready.status).toBe(200);
        expect(await ready.json()).toEqual({service: 'pairlobby-relay', ready: true});

        const server = await fetch(`${relay.url}/v1/server`);
        expect(server.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);

        expect((await fetch(`${relay.url}/metrics`)).status).toBe(401);
        expect((await fetch(`${relay.url}/metrics`, {headers: {authorization: 'Bearer wrong-secret!'}})).status).toBe(401);
        const metrics = await fetch(`${relay.url}/metrics`, {headers: {authorization: `Bearer ${TOKEN}`}});
        expect(metrics.status).toBe(200);
        expect(metrics.headers.get('content-type')).toContain('text/plain');
        const text = await metrics.text();
        expect(text).toContain('pairlobby_relay_info{version="9.9.9"} 1');
        expect(text).toContain('pairlobby_relay_ready 1');
        expect(text).toContain('pairlobby_relay_requests_total{method="GET",status="2xx"} 1');
        // A threshold of 1 ms makes the successful read slow, so the writes-only log still has it.
        expect(lines.map((line) => JSON.parse(line) as {event: string; route: string})).toContainEqual(expect.objectContaining({event: 'slow-request', route: '/v1/server'}));
    });

    test('test_without_a_token_there_is_no_metrics_endpoint', async () => {
        const plain = await startServer({port: 0, dataFile: join(directory, 'plain.sqlite')});
        try {
            expect((await fetch(`${plain.url}/metrics`, {headers: {authorization: `Bearer ${TOKEN}`}})).status).toBe(404);
        } finally {
            await plain.close();
        }
    });

    test('test_settings_read_the_metrics_token_and_slow_threshold', () => {
        expect(relaySettings({}, {PAIRLOBBY_METRICS_TOKEN: 'scrape', PAIRLOBBY_SLOW_REQUEST_MS: '250'})).toMatchObject({metricsToken: 'scrape', slowRequestMs: 250});
        expect(() => relaySettings({}, {PAIRLOBBY_SLOW_REQUEST_MS: 'soon'})).toThrow('PAIRLOBBY_SLOW_REQUEST_MS');
        expect(() => relaySettings({}, {PAIRLOBBY_METRICS_TOKEN: 'a', PAIRLOBBY_METRICS_TOKEN_FILE: '/nowhere'})).toThrow('set PAIRLOBBY_METRICS_TOKEN or PAIRLOBBY_METRICS_TOKEN_FILE, not both');
    });
});
