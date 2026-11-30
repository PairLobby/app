import {parseArgs} from 'node:util';
import {LocalStore} from '@pairlobby/client';
import {ParticipantName} from '@pairlobby/protocol';
import {UsageError} from './context.js';
import {receiverRuntimeName} from './receiver-runtime.js';
import type {ReceiverRuntimeName} from './receiver-runtime.js';
import {parseManagedDuration} from './device-settings.js';
import {validateManagedDeadline} from './managed-deadline.js';
import {RUNTIME_EFFORTS, localModelCatalog} from './model-catalog.js';
import type {ModelCatalog} from './model-catalog.js';

export type SpawnOptions = {runtime?: ReceiverRuntimeName; model?: string; name?: string; effort?: string; workdir?: string; taskIdleTimeoutMs?: number; taskTimeoutMs?: number; resume?: string; room?: string; session?: string; json?: boolean; help?: boolean; preset?: string; savePreset?: string; listPresets?: boolean; deletePreset?: string};

export const AGENT_PRESET_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
export const SPAWN_HELP = `Spawn a local background agent in this room:
  /claude [model] [--name name] [--effort level] [--workdir directory] [--task-timeout 1h]
  /codex [model] [--name name] [--effort level] [--workdir directory] [--task-timeout 1h]
  /qwen [model] [--name name] [--workdir directory] [--task-timeout 1h]
  /spawn <claude|codex|qwen> [model] [options]
  /spawn --resume <operation-id>    recover an interrupted spawn
  /spawn --preset <name> [options]  start an agent from a saved agent preset; options given override it
  /codex [model] [options] --save-preset <name>  spawn, then save its runtime, model, effort, workdir and limits
  /spawn --presets                  list saved agent presets; /spawn --delete-preset <name> removes one
  /agents                         table of all room agents; double-click to copy
  /agent start|stop <name|id>      manage your own spawned receivers

Outside chat: pairlobby spawn <runtime> [model] [options] --room <room> [--session <human-session>] [--json]
Shell Tab completion: eval "$(pairlobby completion zsh)" in ~/.zshrc, or completion bash in ~/.bashrc.
Agent table: arrows/Tab move, PgUp/PgDn page, Enter/double-click copy, R refresh, Esc close.
Origin identifies This session, Other session, or Joined externally; private metadata may be unavailable.
Use --model instead of the positional model if preferred. Tab completes models and effort levels. Quote names/paths containing spaces.
Use --task-idle-timeout and --task-timeout to override this device's managed-request limits for one agent.
Codex effort is checked against its model catalog before inference. Claude requires a CLI with --effort support.
Qwen effort overrides are not supported by this adapter. Provider/model access is verified on the first task.
Agents wait without inference and survive closing chat. /turns parallel allows independent agents to work together.`;

/** Shell-like quoting only: no expansion, evaluation, or subprocess execution. */
export function splitCommand(line: string): string[] {
    const tokens: string[] = [];
    let word = '', quote = '', started = false;
    for (let index = 0; index < line.length; index++) {
        const char = line[index]!;
        if (char === '\\' && quote !== "'") {
            const next = line[index + 1];
            if (next === undefined) {
                throw new UsageError('Incomplete escape in command');
            }
            if (!quote || next === quote || next === '\\') {
                word += next;
                index++;
            } else {
                word += char;
            }
            started = true;
        } else if (quote) {
            if (char === quote) {
                quote = '';
            } else {
                word += char;
            }
        } else if (char === '"' || char === "'") {
            quote = char;
            started = true;
        } else if (/\s/.test(char)) {
            if (started) {
                tokens.push(word);
                word = '';
                started = false;
            }
        } else {
            word += char;
            started = true;
        }
    }
    if (quote) {
        throw new UsageError('Unclosed quote in command');
    }
    if (started) {
        tokens.push(word);
    }
    return tokens;
}

export function parseSpawnOptions(args: string[], cli = false): SpawnOptions {
    const options = {model: {type: 'string'}, name: {type: 'string'}, effort: {type: 'string'}, workdir: {type: 'string'}, 'task-idle-timeout': {type: 'string'}, 'task-timeout': {type: 'string'}, resume: {type: 'string'}, help: {type: 'boolean'}, room: {type: 'string'}, session: {type: 'string'}, json: {type: 'boolean'}, preset: {type: 'string'}, 'save-preset': {type: 'string'}, presets: {type: 'boolean'}, 'delete-preset': {type: 'string'}} as const;
    const {values, positionals, tokens} = parseArgs({args, options, allowPositionals: true, tokens: true, strict: true});
    const seen = new Set<string>();
    for (const token of tokens) {
        if (token.kind === 'option') {
            if (!cli && ['room', 'session', 'json'].includes(token.name)) {
                throw new UsageError('Room and identity are supplied by the current chat; use those options only on the CLI.');
            }
            if (seen.has(token.name)) {
                throw new UsageError(`Duplicate option --${token.name}`);
            }
            seen.add(token.name);
        }
    }
    if (values.help) {
        return {help: true};
    }
    for (const key of ['preset', 'save-preset', 'delete-preset'] as const) {
        const value = values[key];
        if (value !== undefined && !AGENT_PRESET_NAME.test(value)) {
            throw new UsageError(`--${key} takes a preset name: up to 32 letters, digits, - or _, starting with a letter or digit`);
        }
    }
    if (values.presets || values['delete-preset'] !== undefined) {
        const others = [...seen].filter((name) => !['presets', 'delete-preset', 'json'].includes(name));
        if (positionals.length || others.length || (values.presets && values['delete-preset'] !== undefined)) {
            throw new UsageError(values.presets ? '--presets only lists agent presets; use it on its own' : '--delete-preset only removes a preset; use it on its own');
        }
        return values.presets ? {listPresets: true, ...(values.json ? {json: true} : {})} : {deletePreset: values['delete-preset']!, ...(values.json ? {json: true} : {})};
    }
    const result: SpawnOptions = {
        ...(values.model !== undefined ? {model: values.model} : {}),
        ...(values.name !== undefined ? {name: values.name} : {}),
        ...(values.effort !== undefined ? {effort: values.effort} : {}),
        ...(values.workdir !== undefined ? {workdir: values.workdir} : {}),
        ...(values.resume !== undefined ? {resume: values.resume} : {}),
        ...(values.room !== undefined ? {room: values.room} : {}),
        ...(values.session !== undefined ? {session: values.session} : {}),
        ...(values.json !== undefined ? {json: values.json} : {}),
        ...(values.preset !== undefined ? {preset: values.preset} : {}),
        ...(values['save-preset'] !== undefined ? {savePreset: values['save-preset']} : {}),
        ...(values['task-idle-timeout'] ? {taskIdleTimeoutMs: parseManagedDuration('task-idle-timeout', values['task-idle-timeout'])} : {}),
        ...(values['task-timeout'] ? {taskTimeoutMs: parseManagedDuration('task-timeout', values['task-timeout'])} : {})
    };
    if (values.resume) {
        if (positionals.length || values.model || values.name || values.effort || values.workdir || values['task-idle-timeout'] || values['task-timeout'] || values.preset || values['save-preset']) {
            throw new UsageError('--resume reuses the saved options; do not supply new agent settings');
        }
        if (!/^at_[0-9A-Z]{26}$/.test(values.resume)) {
            throw new UsageError('Invalid spawn operation ID');
        }
        return result;
    }
    const runtime = receiverRuntimeName(positionals[0]);
    if (positionals.length || values.preset === undefined) {
        if (!runtime || !['claude', 'codex', 'qwen'].includes(positionals[0]!)) {
            throw new UsageError(values.preset === undefined ? 'Choose a runtime: claude, codex, or qwen. Use /spawn --help for options.' : 'With --preset, a runtime is optional, but a model comes after one: /spawn codex <model> --preset <name>');
        }
        result.runtime = runtime;
    }
    if (positionals.length > 2 || (positionals[1] !== undefined && values.model !== undefined)) {
        throw new UsageError('Use one positional model or --model; use --name and --effort for other settings');
    }
    const model = values.model ?? positionals[1];
    if (model !== undefined) {
        if (!model.trim() || model.length > 200 || /[\x00-\x1f\x7f]/.test(model)) {
            throw new UsageError('Model must be a nonempty identifier without control characters');
        }
        result.model = model;
    }
    if (values.name !== undefined && !ParticipantName.safeParse(values.name).success) {
        throw new UsageError('Name must be 1–64 characters without control characters; all is reserved');
    }
    if (values.workdir !== undefined && !values.workdir.trim()) {
        throw new UsageError('Workdir must not be empty');
    }
    // A preset may still supply the runtime and the rest; it is checked once applied.
    return values.preset === undefined ? validateSpawnOptions(result) : result;
}

/** Checks that need the whole setup: effort against the runtime, and the two request limits together. */
export function validateSpawnOptions(options: SpawnOptions): SpawnOptions {
    if (!options.runtime) {
        throw new UsageError('Choose a runtime: claude, codex, or qwen. Use /spawn --help for options.');
    }
    if (options.effort !== undefined) {
        validateEffort(options.runtime, options.effort);
    }
    if (options.taskIdleTimeoutMs !== undefined && options.taskTimeoutMs !== undefined) {
        try {
            validateManagedDeadline({idleMs: options.taskIdleTimeoutMs, absoluteMs: options.taskTimeoutMs});
        } catch (error) {
            throw new UsageError(error instanceof Error ? error.message : String(error));
        }
    }
    return options;
}

export function validateEffort(runtime: ReceiverRuntimeName, effort: string): void {
    if (runtime === 'qwen') {
        throw new UsageError('Qwen effort overrides are not supported by this adapter. Omit --effort to use its provider configuration.');
    }
    const levels = RUNTIME_EFFORTS[runtime];
    if (!levels.includes(effort)) {
        throw new UsageError(`${runtime} effort must be one of: ${levels.join(', ')}. Model support varies.`);
    }
}

export function isAgentCommand(line: string): boolean {
    return /^\/(spawn|claude|codex|qwen|agents|agent)(?:\s|$)/.test(line);
}

export type AgentCompletionOptions = {cli?: boolean; catalog?: ModelCatalog; presets?: () => AgentPresetChoice[]};

export type AgentPresetChoice = {name: string; runtime: string};

const VALUE_FLAGS = ['--model', '--name', '--effort', '--workdir', '--task-idle-timeout', '--task-timeout', '--resume', '--room', '--session', '--preset', '--save-preset', '--delete-preset'];

/** The model and workdir already on the line, by flag or as the one positional model. */
function spawnWords(words: string[]): {model?: string | undefined; workdir?: string | undefined; positionals: number} {
    let model: string | undefined, workdir: string | undefined, positionals = 0;
    for (let index = 0; index < words.length; index++) {
        const word = words[index]!;
        if (VALUE_FLAGS.includes(word)) {
            const value = words[++index];
            if (word === '--model') {
                model = value;
            } else if (word === '--workdir') {
                workdir = value;
            }
        } else if (!word.startsWith('-')) {
            positionals += 1;
            model ??= word;
        }
    }
    return {model, workdir, positionals};
}

function savedAgentPresets(): AgentPresetChoice[] {
    try {
        return new LocalStore().agentPresets();
    } catch {
        return [];
    }
}

/** Commands, flags, then models and effort levels; a model typed by hand is never refused. */
export function completeAgentCommand(line: string, {cli = false, catalog, presets = savedAgentPresets}: AgentCompletionOptions = {}): string[] | null {
    if (!line.startsWith('/')) {
        return null;
    }
    if (!line.includes(' ')) {
        const matches = ['/claude', '/codex', '/qwen', '/spawn', '/agents', '/agent'].filter((command) => command.startsWith(line));
        return matches.length ? matches.map((command) => command + ' ') : null;
    }
    if (!isAgentCommand(line)) {
        return null;
    }
    if (!/^\/(?:claude|codex|qwen|spawn)\s/.test(line)) {
        return [];
    }
    const start = line.lastIndexOf(' ') + 1;
    let before: string[];
    try {
        splitCommand(line);
        before = splitCommand(line.slice(0, start));
    } catch {
        // A flag-looking word inside an unfinished quoted value is still data.
        return [];
    }
    if (line.startsWith('/spawn ') && line.trim().split(/\s+/).length <= 2 && !line.slice(7).includes(' ')) {
        return ['claude', 'codex', 'qwen', '--preset', '--presets', '--delete-preset', '--resume', '--help'].filter((word) => word.startsWith(line.slice(7))).map((word) => '/spawn ' + word + ' ');
    }
    const spawn = before[0] === '/spawn';
    const named = receiverRuntimeName(spawn ? before[1] : before[0]!.slice(1));
    const words = before.slice(spawn && named ? 2 : 1);
    const prefix = line.slice(start);
    const previous = words.at(-1);
    if (previous === '--preset' || previous === '--delete-preset') {
        const names = presets().filter((preset) => previous === '--delete-preset' || !named || preset.runtime === named).map((preset) => preset.name);
        return names.filter((name) => name.startsWith(prefix)).map((name) => line.slice(0, start) + name + ' ');
    }
    const presetName = words[words.indexOf('--preset') + 1];
    const runtime = named ?? (words.includes('--preset') ? receiverRuntimeName(presets().find((preset) => preset.name.toLowerCase() === presetName?.toLowerCase())?.runtime) : null);
    if (!runtime || words.includes('--resume') || words.includes('--help') || words.includes('--presets') || words.includes('--delete-preset')) {
        return [];
    }
    const {model, workdir, positionals} = spawnWords(words);
    const source = catalog ?? localModelCatalog({workdir});
    let choices: string[];
    if (previous === '--model') {
        choices = source.models(runtime).map((entry) => entry.id);
    } else if (previous === '--effort') {
        choices = runtime === 'qwen' ? [] : source.efforts(runtime, model);
    } else if (previous !== undefined && VALUE_FLAGS.includes(previous)) {
        return [];
    } else if (prefix.startsWith('-')) {
        const flags = ['--model', '--name', ...(runtime === 'qwen' ? [] : ['--effort']), '--workdir', '--task-idle-timeout', '--task-timeout', '--preset', '--save-preset', ...(cli ? ['--room', '--session', '--json'] : []), '--help'];
        choices = flags.filter((flag) => !words.includes(flag) || flag === '--help');
    } else if (positionals === 0 && model === undefined && named) {
        choices = source.models(runtime).map((entry) => entry.id);
    } else {
        return [];
    }
    return choices.filter((choice) => choice.startsWith(prefix)).map((choice) => line.slice(0, start) + choice + ' ');
}
