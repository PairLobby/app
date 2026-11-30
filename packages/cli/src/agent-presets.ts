//! Agent presets: a spawn setup saved on this device under a name, so the same kind of agent
//! starts again without retyping it. Runtime, model, effort, workdir and request limits only.
//! Room presets (`/preset`) are separate: they hold a room's configuration.

import {resolve} from 'node:path';

import type {AgentPreset, LocalStore} from '@pairlobby/client';

import {UsageError} from './context.js';
import {formatDuration} from './when.js';
import {receiverRuntimeName} from './receiver-runtime.js';
import {validateSpawnOptions} from './spawn-options.js';
import type {SpawnOptions} from './spawn-options.js';

/** The options a spawn runs with: the preset's values, then whatever was typed on top. */
export function withAgentPreset(store: LocalStore, options: SpawnOptions): SpawnOptions {
    if (options.preset === undefined) {
        return options;
    }
    const preset = store.agentPreset(options.preset);
    if (!preset) {
        const names = store.agentPresets().map((saved) => saved.name);
        throw new UsageError(`No agent preset named ${options.preset}. ${names.length ? `Saved: ${names.join(', ')}.` : 'Save one with --save-preset <name> on a spawn.'}`);
    }
    const runtime = receiverRuntimeName(preset.runtime);
    if (!runtime) {
        throw new UsageError(`Agent preset ${preset.name} names an unknown runtime, ${preset.runtime}; delete it with --delete-preset ${preset.name}`);
    }
    if (options.runtime && options.runtime !== runtime) {
        throw new UsageError(`Agent preset ${preset.name} starts ${runtime}, not ${options.runtime}; use /spawn --preset ${preset.name}, or another preset`);
    }
    const typedModel = options.model !== undefined;
    return validateSpawnOptions({
        ...options,
        runtime,
        ...(preset.model !== undefined && !typedModel ? {model: preset.model} : {}),
        // A model typed on top may not take the preset's effort, so the effort goes with the model.
        ...(preset.effort !== undefined && options.effort === undefined && !typedModel ? {effort: preset.effort} : {}),
        ...(preset.workdir !== undefined && options.workdir === undefined ? {workdir: preset.workdir} : {}),
        ...(preset.taskIdleTimeoutMs !== undefined && options.taskIdleTimeoutMs === undefined ? {taskIdleTimeoutMs: preset.taskIdleTimeoutMs} : {}),
        ...(preset.taskTimeoutMs !== undefined && options.taskTimeoutMs === undefined ? {taskTimeoutMs: preset.taskTimeoutMs} : {}),
    });
}

/** Saves what this spawn ran with. The agent's name is left out: names are per room. */
export function saveAgentPreset(store: LocalStore, name: string, options: SpawnOptions, now = Date.now()): string {
    const preset: AgentPreset = {
        name,
        savedAt: now,
        runtime: options.runtime!,
        ...(options.model !== undefined ? {model: options.model} : {}),
        ...(options.effort !== undefined ? {effort: options.effort} : {}),
        ...(options.workdir !== undefined ? {workdir: resolve(options.workdir)} : {}),
        ...(options.taskIdleTimeoutMs !== undefined ? {taskIdleTimeoutMs: options.taskIdleTimeoutMs} : {}),
        ...(options.taskTimeoutMs !== undefined ? {taskTimeoutMs: options.taskTimeoutMs} : {}),
    };
    const replaced = store.saveAgentPreset(preset);
    return `${replaced ? 'Replaced' : 'Saved'} agent preset ${name}: ${describeAgentPreset(preset)}. Start another with /spawn --preset ${name}.`;
}

export function describeAgentPreset(preset: AgentPreset): string {
    const parts = [preset.runtime, preset.model ?? 'provider default model'];
    if (preset.effort) {
        parts.push(`effort ${preset.effort}`);
    }
    if (preset.workdir) {
        parts.push(preset.workdir);
    }
    if (preset.taskIdleTimeoutMs !== undefined) {
        parts.push(`inactivity ${formatDuration(preset.taskIdleTimeoutMs)}`);
    }
    if (preset.taskTimeoutMs !== undefined) {
        parts.push(`absolute ${formatDuration(preset.taskTimeoutMs)}`);
    }
    return parts.join(' · ');
}

export function formatAgentPresets(presets: AgentPreset[]): string {
    if (!presets.length) {
        return 'No agent presets yet. Add --save-preset <name> to a spawn to save its runtime, model, effort, workdir and limits.';
    }
    return ['Agent presets on this device (/spawn --preset <name>):', ...presets.map((preset) => `  ${preset.name}  ${describeAgentPreset(preset)}`)].join('\n');
}

export function deleteAgentPreset(store: LocalStore, name: string): string {
    if (!store.deleteAgentPreset(name)) {
        throw new UsageError(`No agent preset named ${name}; /spawn --presets lists them`);
    }
    return `Deleted agent preset ${name}.`;
}
