import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {deploymentProblems, fixtureFiles, protocolDeclarations, surfaceDigest, surfaceProblems} from './protocol-compat.mjs';

const lag = (current, deployed) => {
    const [a, b] = [current, deployed ?? ''].map((value) => /^(\d+)\.(\d+)$/.exec(value));
    return a && b && a[1] === b[1] ? Number(a[2]) - Number(b[2]) : undefined;
};

test('a protocol change on the same kernel fails until the minor goes up', () => {
    const fixtures = [{file: 'kernel-1.2.json', kernel: '1.2'}];
    assert.deepEqual(surfaceProblems({kernel: '1.2', digest: 'a', surface: {kernel: '1.2', digest: 'a'}, fixtures}), []);
    assert.match(surfaceProblems({kernel: '1.2', digest: 'b', surface: {kernel: '1.2', digest: 'a'}, fixtures})[0], /Raise KERNEL_MINOR/);
    assert.match(surfaceProblems({kernel: '1.3', digest: 'b', surface: {kernel: '1.2', digest: 'a'}, fixtures}).join('\n'), /records 1\.2[\s\S]*no wire fixtures for kernel 1\.3/);
    assert.match(surfaceProblems({kernel: '1.2', digest: 'a', surface: undefined, fixtures})[0], /surface\.json is missing/);
    const many = ['1.0', '1.1', '1.2', '1.3'].map((kernel) => ({file: `kernel-${kernel}.json`, kernel}));
    assert.match(surfaceProblems({kernel: '1.3', digest: 'a', surface: {kernel: '1.3', digest: 'a'}, fixtures: many})[0], /keeps the current kernel and 2 previous/);
});

test('a deployment fails the gate when more than one minor behind or silent', () => {
    const at = (kernel) => [{url: 'https://relay.example.com', kernel}];
    assert.deepEqual(deploymentProblems('1.4', at('1.4'), lag), []);
    assert.deepEqual(deploymentProblems('1.4', at('1.3'), lag), []);
    assert.deepEqual(deploymentProblems('1.4', at('1.5'), lag), []);
    assert.match(deploymentProblems('1.4', at('1.2'), lag)[0], /2 minors behind 1\.4/);
    assert.match(deploymentProblems('1.4', at(undefined), lag)[0], /reports kernel \(none\)/);
    assert.match(deploymentProblems('2.0', at('1.9'), lag)[0], /reports kernel 1\.9/);
});

test('fixtures sort by kernel and the surface ignores comments', () => {
    const directory = mkdtempSync(join(tmpdir(), 'pairlobby-compat-test-'));
    try {
        for (const name of ['kernel-1.10.json', 'kernel-1.9.json', 'surface.json', 'kernel-x.json']) {
            writeFileSync(join(directory, name), '{}');
        }
        assert.deepEqual(fixtureFiles(directory).map((fixture) => fixture.kernel), ['1.9', '1.10']);
        const before = surfaceDigest(new Map([['a.d.ts', 'export declare const A: string;\n']]));
        assert.equal(surfaceDigest(new Map([['a.d.ts', '/** Explained. */\nexport declare const A: string; // why\n']])), before);
        assert.notEqual(surfaceDigest(new Map([['a.d.ts', 'export declare const A: number;\n']])), before);
        const declarations = protocolDeclarations();
        assert.ok(declarations.has('kernel.d.ts') && declarations.has('http.d.ts'));
        assert.equal(surfaceDigest(declarations), surfaceDigest(protocolDeclarations()));
    } finally {
        rmSync(directory, {recursive: true, force: true});
    }
});
