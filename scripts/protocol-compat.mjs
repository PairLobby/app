#!/usr/bin/env node
// The protocol compatibility policy in PROTOCOL-COMPAT.md, as checks. Run after a build.
//
//   node scripts/protocol-compat.mjs                     # check: the protocol surface matches the recorded kernel, and fixtures exist
//   node scripts/protocol-compat.mjs --record            # after raising KERNEL_MINOR: record the surface and this kernel's wire fixtures
//   node scripts/protocol-compat.mjs --deployments URL…  # fail when a deployed relay's kernel is more than one minor behind
//
// The surface is every declaration @pairlobby/protocol exports, comments stripped. When it
// changes, the wire may have changed, so the kernel minor must go up before it is recorded.
import {createHash} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const COMPAT_DIRECTORY = join(root, 'fixtures', 'compat');
export const KEPT_PREVIOUS = 2;
const SURFACE_FILE = join(COMPAT_DIRECTORY, 'surface.json');
const EXAMPLE_URL = 'http://relay.example.com';

const protocol = () => import(pathToFileURL(join(root, 'packages/protocol/dist/index.js')).href);

/**
 * The protocol's declarations, emitted fresh from source. The .d.ts files in dist/ are not
 * used: an incremental build can print the same types differently from a clean one.
 */
export function protocolDeclarations(project = join(root, 'packages/protocol/tsconfig.json')) {
    const config = ts.getParsedCommandLineOfConfigFile(project, {}, {...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
        throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    }});
    const options = {...config.options, declaration: true, emitDeclarationOnly: true, declarationMap: false, sourceMap: false, composite: false, incremental: false, tsBuildInfoFile: undefined};
    const declarations = new Map();
    ts.createProgram(config.fileNames, options).emit(undefined, (name, text) => {
        if (name.endsWith('.d.ts')) {
            declarations.set(basename(name), text);
        }
    });
    return declarations;
}

/** A digest of the declarations with comments stripped, so a doc comment does not count as a change. */
export function surfaceDigest(declarations = protocolDeclarations()) {
    const printer = ts.createPrinter({removeComments: true});
    const hash = createHash('sha256');
    for (const name of [...declarations.keys()].sort()) {
        const source = ts.createSourceFile(name, declarations.get(name), ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
        hash.update(`${name}\n${printer.printFile(source)}\n`);
    }
    return `sha256:${hash.digest('hex')}`;
}

export function fixtureFiles(directory = COMPAT_DIRECTORY) {
    const files = existsSync(directory) ? readdirSync(directory).filter((file) => /^kernel-\d+\.\d+\.json$/.test(file)) : [];
    return files.map((file) => ({file, kernel: file.slice('kernel-'.length, -'.json'.length)})).sort((a, b) => compareKernels(a.kernel, b.kernel));
}

function compareKernels(a, b) {
    const [aMajor, aMinor] = a.split('.').map(Number);
    const [bMajor, bMinor] = b.split('.').map(Number);
    return aMajor - bMajor || aMinor - bMinor;
}

/** What is wrong with the recorded surface and fixtures for this kernel; empty when nothing is. */
export function surfaceProblems({kernel, digest, surface, fixtures}) {
    const problems = [];
    if (!surface) {
        problems.push('fixtures/compat/surface.json is missing; run node scripts/protocol-compat.mjs --record');
    } else if (surface.digest !== digest && surface.kernel === kernel) {
        problems.push(`@pairlobby/protocol changed but the kernel is still ${kernel}. Raise KERNEL_MINOR in packages/protocol/src/kernel.ts, build, then run node scripts/protocol-compat.mjs --record. If nothing on the wire changed (a type moved, TypeScript was upgraded), run it with --record --same-kernel and say why in the pull request.`);
    } else if (surface.kernel !== kernel) {
        problems.push(`the kernel is ${kernel} but fixtures/compat/surface.json records ${surface.kernel}; run node scripts/protocol-compat.mjs --record`);
    }
    if (!fixtures.some((fixture) => fixture.kernel === kernel)) {
        problems.push(`no wire fixtures for kernel ${kernel}; run node scripts/protocol-compat.mjs --record`);
    }
    if (fixtures.length > KEPT_PREVIOUS + 1) {
        problems.push(`fixtures/compat keeps the current kernel and ${KEPT_PREVIOUS} previous ones, but has ${fixtures.length}; run --record to prune`);
    }
    return problems;
}

/** Deployments more than one minor behind, on another major, or not saying which kernel they run. */
export function deploymentProblems(current, deployments, kernelLag) {
    const problems = [];
    for (const {url, kernel} of deployments) {
        const lag = kernelLag(current, kernel);
        if (lag === undefined) {
            problems.push(`${url} reports kernel ${kernel ?? '(none)'}; this checkout is ${current}. Deploy a relay built on these packages.`);
        } else if (lag > 1) {
            problems.push(`${url} runs kernel ${kernel}, ${lag} minors behind ${current}; deploy it before merging another protocol change.`);
        }
    }
    return problems;
}

const ROUTES = [
    ['GET', /^\/v1\/server$/, 'ServerDescription'],
    ['POST', /^\/v1\/rooms$/, 'CreateRoomResponse'],
    ['POST', /^\/v1\/rooms\/[^/]+\/invites$/, 'CreateInviteResponse'],
    ['POST', /^\/v1\/invites\/[^/]+\/redeem$|^\/v1\/invites\/redeem$/, 'RedeemInviteResponse'],
    ['POST', /^\/v1\/rooms\/[^/]+\/events$/, 'SendEventResponse'],
    ['GET', /^\/v1\/rooms\/[^/]+\/events$/, 'ReadEventsResponse'],
    ['GET', /^\/v1\/rooms\/[^/]+\/snapshot$|^\/v1\/rooms\/[^/]+$/, 'RoomSnapshot'],
    ['GET', /^\/v1\/rooms\/[^/]+\/export$/, 'ExportResponse'],
];

/** Runs a short session against a throwaway relay and keeps each JSON response with the schema that reads it. */
async function recordWire() {
    const {startServer} = await import(pathToFileURL(join(root, 'packages/local-server/dist/index.js')).href);
    const {PairLobbyClient} = await import(pathToFileURL(join(root, 'packages/client/dist/index.js')).href);
    const {newId} = await protocol();
    const directory = mkdtempSync(join(tmpdir(), 'pairlobby-compat-'));
    const relay = await startServer({host: '127.0.0.1', port: 0, dataFile: join(directory, 'relay.sqlite')});
    const responses = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
        const response = await originalFetch(input, init);
        const url = new URL(typeof input === 'string' ? input : input.url);
        const method = init?.method ?? 'GET';
        const route = ROUTES.find(([routeMethod, pattern]) => routeMethod === method && pattern.test(url.pathname));
        if (route && response.ok && response.headers.get('content-type')?.includes('application/json')) {
            responses.push({schema: route[2], method, route: url.pathname.replace(/\/(rm|ev|pt|in)_[^/]+/g, '/:id'), body: await response.clone().json()});
        }
        return response;
    };
    const client = new PairLobbyClient(relay.url);
    try {
        await client.describe();
        const owner = await client.createRoom('compat fixtures', {displayName: 'owner', kind: 'human', sessionId: newId('session')});
        const invite = await client.mintInvite(owner.roomId, owner.participantCredential);
        const agent = await client.redeemInvite(invite.code, {displayName: 'agent', kind: 'agent', sessionId: newId('session')});
        await client.send(owner.roomId, owner.participantCredential, {type: 'message', recipientId: agent.participantId, payload: {text: 'Please review the change.', priority: 'normal'}, idempotencyKey: newId('event')});
        await client.send(owner.roomId, agent.participantCredential, {type: 'message', payload: {text: 'Reviewed, no findings.', priority: 'normal'}, idempotencyKey: newId('event')});
        await client.readEvents(owner.roomId, owner.participantCredential, 0);
        await client.snapshot(owner.roomId, owner.participantCredential);
        await client.export(owner.roomId, owner.controllerCredential);
    } finally {
        globalThis.fetch = originalFetch;
        client.closeLive();
        await relay.close();
        rmSync(directory, {recursive: true, force: true});
    }
    // No addresses of this machine in a committed file.
    return JSON.parse(JSON.stringify(responses).replaceAll(relay.url, EXAMPLE_URL).replace(/"shareUrls":\[[^\]]*\]/g, `"shareUrls":["${EXAMPLE_URL}"]`).replace(/"version":"\d+\.\d+\.\d+[^"]*"/g, '"version":"0.0.0"'));
}

async function record(sameKernel) {
    const {KERNEL_VERSION} = await protocol();
    const digest = surfaceDigest();
    const surface = existsSync(SURFACE_FILE) ? JSON.parse(readFileSync(SURFACE_FILE, 'utf8')) : undefined;
    if (surface && surface.kernel === KERNEL_VERSION && surface.digest !== digest && !sameKernel) {
        throw new Error(`the protocol changed and the kernel is still ${KERNEL_VERSION}: raise KERNEL_MINOR first, or pass --same-kernel when nothing on the wire changed`);
    }
    writeFileSync(SURFACE_FILE, `${JSON.stringify({kernel: KERNEL_VERSION, digest}, null, 4)}\n`);
    const responses = await recordWire();
    writeFileSync(join(COMPAT_DIRECTORY, `kernel-${KERNEL_VERSION}.json`), `${JSON.stringify({kernel: KERNEL_VERSION, responses}, null, 4)}\n`);
    const fixtures = fixtureFiles();
    for (const {file} of fixtures.slice(0, Math.max(0, fixtures.length - KEPT_PREVIOUS - 1))) {
        rmSync(join(COMPAT_DIRECTORY, file));
        console.log(`removed ${file}: older than the two previous kernels`);
    }
    console.log(`recorded kernel ${KERNEL_VERSION}: ${responses.length} responses, surface ${digest.slice(0, 19)}`);
}

async function check() {
    const {KERNEL_VERSION} = await protocol();
    const surface = existsSync(SURFACE_FILE) ? JSON.parse(readFileSync(SURFACE_FILE, 'utf8')) : undefined;
    const problems = surfaceProblems({kernel: KERNEL_VERSION, digest: surfaceDigest(), surface, fixtures: fixtureFiles()});
    for (const problem of problems) {
        console.error(`::error::${problem}`);
    }
    if (problems.length) {
        process.exit(1);
    }
    console.log(`protocol surface matches kernel ${KERNEL_VERSION}; fixtures: ${fixtureFiles().map((fixture) => fixture.kernel).join(', ')}`);
}

async function checkDeployments(urls) {
    const {KERNEL_VERSION, kernelLag} = await protocol();
    if (!urls.length) {
        throw new Error('--deployments takes one or more relay URLs');
    }
    const deployments = [];
    for (const url of urls) {
        const response = await fetch(new URL('/v1/server', url), {signal: AbortSignal.timeout(15_000)});
        if (!response.ok) {
            throw new Error(`${url}/v1/server answered ${response.status}`);
        }
        const description = await response.json();
        deployments.push({url, kernel: typeof description.kernel === 'string' ? description.kernel : undefined});
        console.log(`${url}: kernel ${description.kernel ?? '(none)'}`);
    }
    const problems = deploymentProblems(KERNEL_VERSION, deployments, kernelLag);
    for (const problem of problems) {
        console.error(`::error::${problem}`);
    }
    if (problems.length) {
        process.exit(1);
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    if (args.includes('--record')) {
        await record(args.includes('--same-kernel'));
    } else if (args.includes('--deployments')) {
        await checkDeployments(args.filter((arg) => !arg.startsWith('--')));
    } else {
        await check();
    }
}
