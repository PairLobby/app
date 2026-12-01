import {execFile} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {afterEach, beforeEach, expect, test} from 'vitest';

import {CLAUDE_MODELS, RUNTIME_EFFORTS, codexModels, localModelCatalog, qwenModels} from '../src/model-catalog.js';
import type {ModelCatalog} from '../src/model-catalog.js';
import {writeQwenEffortSettings} from '../src/qwen-receiver.js';
import {completionScript, shellCompletions} from '../src/shell-completion.js';
import {completeAgentCommand} from '../src/spawn-options.js';

const execute = promisify(execFile);
let directory: string;

const CATALOG: ModelCatalog = {
    models: (runtime) => (runtime === 'codex' ? [{id: 'gpt-alpha', efforts: ['low', 'high']}, {id: 'gpt-beta'}] : runtime === 'claude' ? CLAUDE_MODELS : [{id: 'qwen-coder'}]),
    efforts: (runtime, model) => (runtime === 'codex' && model === 'gpt-alpha' ? ['low', 'high'] : RUNTIME_EFFORTS[runtime]),
};

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pairlobby-model-catalog-'));
});

afterEach(() => {
    rmSync(directory, {recursive: true, force: true});
});

function writeCodexCache(home: string): void {
    mkdirSync(home, {recursive: true});
    writeFileSync(join(home, 'models_cache.json'), JSON.stringify({fetched_at: '2026-11-29T00:00:00Z', models: [
        {slug: 'gpt-alpha', visibility: 'list', supported_reasoning_levels: [{effort: 'low'}, {effort: 'high'}]},
        {slug: 'gpt-hidden', visibility: 'hide', supported_reasoning_levels: [{effort: 'low'}]},
        {slug: 'gpt-beta', visibility: 'list'},
        {slug: 'not a model', visibility: 'list'},
    ]}));
}

test('test_codex_models_come_from_its_local_cache_without_hidden_ones', () => {
    const home = join(directory, 'codex');
    expect(codexModels(home)).toEqual([]);
    writeCodexCache(home);
    expect(codexModels(home)).toEqual([{id: 'gpt-alpha', efforts: ['low', 'high']}, {id: 'gpt-beta'}]);
    const catalog = localModelCatalog({codexHome: home});
    expect(catalog.efforts('codex', 'gpt-alpha')).toEqual(['low', 'high']);
    expect(catalog.efforts('codex', 'gpt-beta')).toEqual(RUNTIME_EFFORTS.codex);
    expect(catalog.efforts('codex', 'gpt-unknown')).toEqual(RUNTIME_EFFORTS.codex);
    writeFileSync(join(home, 'models_cache.json'), '{not json');
    expect(codexModels(home)).toEqual([]);
});

test('test_qwen_models_come_from_user_and_project_settings_in_either_shape', () => {
    const home = join(directory, 'qwen');
    const project = join(directory, 'project');
    mkdirSync(home, {recursive: true});
    mkdirSync(join(project, '.qwen'), {recursive: true});
    writeFileSync(join(home, 'settings.json'), JSON.stringify({model: {name: 'qwen-coder'}, modelProviders: {openai: [{id: 'qwen-coder', name: 'Coder'}, {id: 'qwen-max'}]}}));
    writeFileSync(join(project, '.qwen', 'settings.json'), JSON.stringify({modelProviders: {local: {protocol: 'openai', models: [{id: 'qwen-local'}, {id: 'qwen-max'}]}}}));
    expect(qwenModels(home, project).map((model) => model.id)).toEqual(['qwen-coder', 'qwen-max', 'qwen-local']);
    expect(qwenModels(join(directory, 'none'), join(directory, 'none')).length).toBe(0);
});

test('test_spawn_completion_offers_models_then_the_efforts_that_model_takes', () => {
    const complete = (line: string) => completeAgentCommand(line, {catalog: CATALOG});
    expect(complete('/codex ')).toEqual(['/codex gpt-alpha ', '/codex gpt-beta ']);
    expect(complete('/codex gpt-a')).toEqual(['/codex gpt-alpha ']);
    expect(complete('/spawn codex --model gpt-b')).toEqual(['/spawn codex --model gpt-beta ']);
    expect(complete('/codex gpt-alpha --effort ')).toEqual(['/codex gpt-alpha --effort low ', '/codex gpt-alpha --effort high ']);
    expect(complete('/codex --effort h')).toEqual(['/codex --effort high ']);
    expect(complete('/claude --model gpt-alpha --effort x')).toEqual(['/claude --model gpt-alpha --effort xhigh ']);
    expect(complete('/claude op')).toEqual(['/claude opus ']);
    expect(complete('/qwen ')).toEqual(['/qwen qwen-coder ']);
    expect(complete('/qwen --effort x')).toEqual(['/qwen --effort xhigh ']);
    // Once a model is chosen, only flags are offered; names and paths are never guessed.
    expect(complete('/codex gpt-alpha ')).toEqual([]);
    expect(complete('/codex --name ')).toEqual([]);
    expect(complete('/codex --workdir "/a b" --ef')).toEqual(['/codex --workdir "/a b" --effort ']);
    expect(complete('/codex --effort low --')).not.toContain('/codex --effort low --effort ');
    expect(complete('/spawn --resume ')).toEqual([]);
});

test('test_shell_completion_completes_pairlobby_spawn_with_cli_flags', async () => {
    expect(shellCompletions(['spawn', 'co'], CATALOG)).toEqual(['codex']);
    expect(shellCompletions(['spawn', 'codex', ''], CATALOG)).toEqual(['gpt-alpha', 'gpt-beta']);
    expect(shellCompletions(['spawn', 'codex', '--r'], CATALOG)).toEqual(['--room']);
    expect(shellCompletions(['spawn', 'codex', 'gpt-alpha', '--effort', ''], CATALOG)).toEqual(['low', 'high']);
    expect(shellCompletions(['se'], CATALOG)).toEqual([]);
    expect(shellCompletions(['send', ''], CATALOG)).toEqual([]);
    expect(completionScript('bash')).toContain('complete -o default -F _pairlobby_complete pairlobby');
    expect(completionScript('zsh')).toContain('compdef _pairlobby_complete pairlobby');
    expect(completionScript('fish')).toBeUndefined();

    const home = join(directory, 'codex');
    writeCodexCache(home);
    const {stdout} = await execute(process.execPath, [resolve('packages/cli/dist/main.js'), '__complete', 'spawn', 'codex', 'gpt-alpha', '--effort', ''], {env: {...process.env, CODEX_HOME: home, PAIRLOBBY_DATA_DIR: join(directory, 'client'), PAIRLOBBY_NO_UPDATE_CHECK: '1'}, timeout: 15_000});
    expect(stdout.trim().split('\n')).toEqual(['low', 'high']);
    await expect(execute(process.execPath, [resolve('packages/cli/dist/main.js'), 'completion', 'fish'], {env: {...process.env, PAIRLOBBY_DATA_DIR: join(directory, 'client'), PAIRLOBBY_NO_UPDATE_CHECK: '1'}, timeout: 15_000})).rejects.toMatchObject({stderr: expect.stringContaining('takes bash or zsh')});
});

test('test_qwen_effort_goes_into_a_receiver_settings_file_that_keeps_system_settings', () => {
    const file = join(directory, 'qwen-system-settings.json');
    const systemFile = join(directory, 'system.json');
    expect(writeQwenEffortSettings({effort: 'high', file, systemFile})).toBe(file);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({model: {reasoningEffort: 'high'}});
    expect(statSync(file).mode & 0o777).toBe(0o600);
    writeFileSync(systemFile, JSON.stringify({telemetry: {enabled: false}, model: {name: 'qwen-coder', reasoningEffort: 'low'}}));
    writeQwenEffortSettings({effort: 'max', file, systemFile});
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({telemetry: {enabled: false}, model: {name: 'qwen-coder', reasoningEffort: 'max'}});
    writeFileSync(systemFile, '{\n  // managed by IT\n  "model": {}\n}');
    expect(() => writeQwenEffortSettings({effort: 'max', file, systemFile})).toThrow('not plain JSON');
});
