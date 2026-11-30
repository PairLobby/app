import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {afterEach, beforeEach, expect, test} from 'vitest';
import {LocalStore, PairLobbyClient} from '@pairlobby/client';
import {newId} from '@pairlobby/protocol';
import {startServer} from '@pairlobby/local-server';

import {deleteAgentPreset, formatAgentPresets, saveAgentPreset, withAgentPreset} from '../src/agent-presets.js';
import {CLAUDE_MODELS, RUNTIME_EFFORTS} from '../src/model-catalog.js';
import type {ModelCatalog} from '../src/model-catalog.js';
import {spawnAgent} from '../src/spawn-agent.js';
import type {SpawnDependencies} from '../src/spawn-agent.js';
import {completeAgentCommand, parseSpawnOptions} from '../src/spawn-options.js';

let directory: string;
let store: LocalStore;

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pairlobby-agent-presets-'));
    store = new LocalStore(join(directory, 'device'));
});

afterEach(() => {
    rmSync(directory, {recursive: true, force: true});
});

test('test_preset_flags_parse_and_reject_mixed_use', () => {
    expect(parseSpawnOptions(['--preset', 'reviewer'])).toEqual({preset: 'reviewer'});
    expect(parseSpawnOptions(['codex', 'gpt-x', '--preset', 'reviewer'])).toMatchObject({runtime: 'codex', model: 'gpt-x', preset: 'reviewer'});
    expect(parseSpawnOptions(['codex', '--effort', 'high', '--save-preset', 'deep'])).toMatchObject({runtime: 'codex', effort: 'high', savePreset: 'deep'});
    expect(parseSpawnOptions(['--presets'])).toEqual({listPresets: true});
    expect(parseSpawnOptions(['--presets', '--json'], true)).toEqual({listPresets: true, json: true});
    expect(parseSpawnOptions(['--delete-preset', 'deep'])).toEqual({deletePreset: 'deep'});
    expect(() => parseSpawnOptions(['--preset', 'two words'])).toThrow('takes a preset name');
    expect(() => parseSpawnOptions(['--preset', 'reviewer', 'gpt-x'])).toThrow('a model comes after one');
    expect(() => parseSpawnOptions(['--presets', 'codex'])).toThrow('use it on its own');
    expect(() => parseSpawnOptions(['--delete-preset', 'deep', '--model', 'gpt-x'])).toThrow('use it on its own');
    expect(() => parseSpawnOptions(['--resume', 'at_01ARZ3NDEKTSV4RRFFQ69G5FAV', '--preset', 'deep'])).toThrow('--resume reuses');
    expect(() => parseSpawnOptions(['codex'])).not.toThrow();
    expect(() => parseSpawnOptions([])).toThrow('Choose a runtime');
});

test('test_a_preset_supplies_settings_and_typed_options_win', () => {
    const workdir = join(directory, 'project');
    const options = parseSpawnOptions(['codex', 'gpt-x', '--effort', 'high', '--workdir', workdir, '--task-idle-timeout', '20m', '--task-timeout', '2h', '--name', 'reviewer']);
    expect(saveAgentPreset(store, 'Deep', options, 1)).toBe(`Saved agent preset Deep: codex · gpt-x · effort high · ${workdir} · inactivity 20 minutes · absolute 2 hours. Start another with /spawn --preset Deep.`);
    expect(store.agentPreset('deep')).toEqual({name: 'Deep', savedAt: 1, runtime: 'codex', model: 'gpt-x', effort: 'high', workdir, taskIdleTimeoutMs: 1_200_000, taskTimeoutMs: 7_200_000});
    // Names are per room, so a preset never keeps one.
    expect(readFileSync(join(directory, 'device', 'agent-presets.json'), 'utf8')).not.toContain('reviewer');

    expect(withAgentPreset(store, parseSpawnOptions(['--preset', 'deep']))).toMatchObject({runtime: 'codex', model: 'gpt-x', effort: 'high', workdir, taskIdleTimeoutMs: 1_200_000, taskTimeoutMs: 7_200_000});
    expect(withAgentPreset(store, parseSpawnOptions(['--preset', 'deep', '--effort', 'low', '--name', 'second']))).toMatchObject({effort: 'low', name: 'second', model: 'gpt-x'});
    // A different model may not take the preset's effort, so the effort is dropped with the model.
    const swapped = withAgentPreset(store, parseSpawnOptions(['codex', 'gpt-y', '--preset', 'deep']));
    expect(swapped).toMatchObject({model: 'gpt-y', workdir});
    expect(swapped.effort).toBeUndefined();
    expect(() => withAgentPreset(store, parseSpawnOptions(['claude', '--preset', 'deep']))).toThrow('starts codex, not claude');
    expect(() => withAgentPreset(store, parseSpawnOptions(['--preset', 'deep', '--task-idle-timeout', '3h']))).toThrow();
    expect(() => withAgentPreset(store, parseSpawnOptions(['--preset', 'missing']))).toThrow('No agent preset named missing. Saved: Deep.');

    expect(saveAgentPreset(store, 'deep', parseSpawnOptions(['claude']), 2)).toContain('Replaced agent preset deep: claude · provider default model');
    expect(store.agentPresets()).toEqual([{name: 'deep', savedAt: 2, runtime: 'claude'}]);
    expect(formatAgentPresets(store.agentPresets())).toContain('  deep  claude · provider default model');
    expect(deleteAgentPreset(store, 'DEEP')).toBe('Deleted agent preset DEEP.');
    expect(() => deleteAgentPreset(store, 'deep')).toThrow('No agent preset named deep');
    expect(formatAgentPresets([])).toContain('No agent presets yet');
});

test('test_completion_offers_preset_flags_and_saved_names', () => {
    const catalog: ModelCatalog = {models: (runtime) => (runtime === 'claude' ? CLAUDE_MODELS : []), efforts: (runtime) => RUNTIME_EFFORTS[runtime]};
    const presets = () => [{name: 'deep', runtime: 'codex'}, {name: 'docs', runtime: 'claude'}];
    const complete = (line: string) => completeAgentCommand(line, {catalog, presets});
    expect(complete('/spawn --pre')).toEqual(['/spawn --preset ', '/spawn --presets ']);
    expect(complete('/spawn --preset ')).toEqual(['/spawn --preset deep ', '/spawn --preset docs ']);
    expect(complete('/codex --preset ')).toEqual(['/codex --preset deep ']);
    expect(complete('/spawn --delete-preset d')).toEqual(['/spawn --delete-preset deep ', '/spawn --delete-preset docs ']);
    // The preset's runtime decides which flags fit.
    expect(complete('/spawn --preset docs --ef')).toEqual(['/spawn --preset docs --effort ']);
    expect(complete('/spawn --preset docs --effort m')).toEqual(['/spawn --preset docs --effort medium ', '/spawn --preset docs --effort max ']);
    expect(complete('/spawn --preset docs --save')).toEqual(['/spawn --preset docs --save-preset ']);
    expect(complete('/spawn --preset docs --save-preset ')).toEqual([]);
    expect(complete('/spawn --presets ')).toEqual([]);
});

test('test_spawning_from_a_preset_starts_the_saved_setup', async () => {
    const relay = await startServer({port: 0, dataFile: join(directory, 'room.sqlite')});
    const client = new PairLobbyClient(relay.url);
    try {
        const human = newId('session');
        const created = await client.createRoom('preset tests', {displayName: 'human', kind: 'human', sessionId: human});
        store.upsertRoom({roomId: created.roomId, name: created.room.name, serverUrl: relay.url, createdAt: created.room.createdAt, expiresAt: created.room.expiresAt, controls: true, sessions: [{participantId: created.participantId, sessionId: human, displayName: 'human', kind: 'human', role: 'member', joinedAt: Date.now(), lastReadSeq: 0, cwd: directory}]});
        store.putCredential(created.roomId, human, created.participantCredential);
        const context = {store, roomId: created.roomId, sessionId: human};
        const dependencies: SpawnDependencies = {preflight: async () => process.execPath, start: async () => ({pid: process.pid, runtime: 'claude', state: 'available'})};

        const first = parseSpawnOptions(['claude', 'opus', '--effort', 'high', '--workdir', directory, '--task-timeout', '3h', '--save-preset', 'architect']);
        await spawnAgent(context, withAgentPreset(store, first), dependencies);
        saveAgentPreset(store, first.savePreset!, first);

        const again = await spawnAgent(context, withAgentPreset(store, parseSpawnOptions(['--preset', 'architect', '--name', 'second-architect'])), dependencies);
        expect(again).toMatchObject({name: 'second-architect', runtime: 'claude', model: 'opus', effort: 'high', absoluteTimeoutMs: 10_800_000});
        expect(again.workdir).toBe(realpathSync(directory));
    } finally {
        client.closeLive();
        await relay.close();
    }
});

test('test_the_shell_lists_and_deletes_agent_presets', async () => {
    const run = async (args: string[]) => (await promisify(execFile)(process.execPath, [resolve('packages/cli/dist/main.js'), ...args], {env: {...process.env, PAIRLOBBY_DATA_DIR: join(directory, 'device'), PAIRLOBBY_NO_UPDATE_CHECK: '1'}, timeout: 15_000})).stdout;
    saveAgentPreset(store, 'reviewer', parseSpawnOptions(['codex', 'gpt-x', '--effort', 'high']), 1);
    expect(await run(['spawn', '--presets'])).toContain('reviewer  codex · gpt-x · effort high');
    expect(JSON.parse(await run(['spawn', '--presets', '--json']))).toEqual({presets: [{name: 'reviewer', savedAt: 1, runtime: 'codex', model: 'gpt-x', effort: 'high'}]});
    expect(await run(['spawn', '--delete-preset', 'reviewer'])).toContain('Deleted agent preset reviewer.');
    expect(store.agentPresets()).toEqual([]);
});
