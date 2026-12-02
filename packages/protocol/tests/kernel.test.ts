import {readFileSync, readdirSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {expect, test} from 'vitest';
import {describeRelay} from '@pairlobby/server-core';

import * as protocol from '../src/index.js';
import {KERNEL_VERSION, PROTOCOL_VERSION, kernelLag, parseKernelVersion} from '../src/index.js';

type RecordedResponse = {schema: string; method: string; route: string; body: unknown};
type WireFixture = {kernel: string; responses: RecordedResponse[]};

const COMPAT = resolve('fixtures/compat');

test('test_the_kernel_major_is_the_protocol_version_and_relays_report_it', () => {
    expect(parseKernelVersion(KERNEL_VERSION)?.major).toBe(PROTOCOL_VERSION);
    expect(describeRelay({limits: {maxParticipants: 2, maxEventPayloadBytes: 1, maxRetainedEvents: 1, maxRetainedEventBytes: 1}, features: []}).kernel).toBe(KERNEL_VERSION);
    expect(protocol.ServerDescription.parse({kernel: '1.4'}).kernel).toBe('1.4');
});

test('test_kernel_lag_counts_minors_and_refuses_other_majors', () => {
    expect(kernelLag('1.4', '1.4')).toBe(0);
    expect(kernelLag('1.4', '1.3')).toBe(1);
    expect(kernelLag('1.4', '1.2')).toBe(2);
    expect(kernelLag('1.4', '1.5')).toBe(-1);
    expect(kernelLag('2.0', '1.9')).toBeUndefined();
    expect(kernelLag('1.4', undefined)).toBeUndefined();
    expect(kernelLag('1.4', '1.4.0')).toBeUndefined();
    expect(parseKernelVersion('v1.0')).toBeUndefined();
});

// A relay or client from the two previous kernels sends these; today's schemas must still read them.
test('test_wire_fixtures_from_kept_kernels_still_parse', () => {
    const files = readdirSync(COMPAT).filter((file) => /^kernel-\d+\.\d+\.json$/.test(file));
    expect(files).toContain(`kernel-${KERNEL_VERSION}.json`);
    for (const file of files) {
        const fixture = JSON.parse(readFileSync(join(COMPAT, file), 'utf8')) as WireFixture;
        expect(fixture.responses.length).toBeGreaterThan(0);
        for (const response of fixture.responses) {
            const schema = (protocol as unknown as Record<string, {safeParse?: (value: unknown) => {success: boolean; error?: unknown}}>)[response.schema];
            expect(schema?.safeParse, `${file}: ${response.schema} is no longer exported`).toBeTypeOf('function');
            const parsed = schema!.safeParse!(response.body);
            expect(parsed.success, `${file}: ${response.method} ${response.route} no longer parses as ${response.schema}: ${String(parsed.error)}`).toBe(true);
        }
    }
});
