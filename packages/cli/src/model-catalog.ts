//! The models and effort levels spawn completion offers. Codex lists its models and their
//! effort levels in a local cache, Qwen in its settings files, and Claude takes a short list
//! of aliases and model names. Completion only suggests: any other model still passes through.

import {readFileSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

import type {ReceiverRuntimeName} from './receiver-runtime.js';

export type CatalogModel = {id: string; efforts?: string[] | undefined};

export type CatalogOptions = {codexHome?: string | undefined; qwenHome?: string | undefined; workdir?: string | undefined};

export type ModelCatalog = {models: (runtime: ReceiverRuntimeName) => CatalogModel[]; efforts: (runtime: ReceiverRuntimeName, model?: string) => string[]};

export const RUNTIME_EFFORTS: Record<ReceiverRuntimeName, string[]> = {
    claude: ['low', 'medium', 'high', 'xhigh', 'max'],
    codex: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
    qwen: ['low', 'medium', 'high', 'xhigh', 'max'],
};

/** Claude Code resolves an alias to the newest model of that family. */
export const CLAUDE_MODELS: CatalogModel[] = ['fable', 'opus', 'sonnet', 'haiku', 'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'].map((id) => ({id}));

type CachedFile = {size: number; modified: number; value: unknown};

const files = new Map<string, CachedFile>();

/** Parsed JSON, read again only when the file changes; undefined when missing or unreadable. */
function readJson(path: string): unknown {
    try {
        const stat = statSync(path);
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) {
            return undefined;
        }
        const cached = files.get(path);
        if (cached?.size === stat.size && cached.modified === stat.mtimeMs) {
            return cached.value;
        }
        const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
        files.set(path, {size: stat.size, modified: stat.mtimeMs, value});
        return value;
    } catch {
        return undefined;
    }
}

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function plainId(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() && value.length <= 200 && !/[\s\x00-\x1f\x7f]/.test(value) ? value : undefined;
}

/** Listed models from `$CODEX_HOME/models_cache.json`, with the effort levels each one takes. */
export function codexModels(codexHome?: string): CatalogModel[] {
    const cache = record(readJson(join(codexHome ?? process.env['CODEX_HOME'] ?? join(homedir(), '.codex'), 'models_cache.json')));
    const entries = Array.isArray(cache?.['models']) ? cache['models'] : [];
    const models: CatalogModel[] = [];
    for (const entry of entries.map(record)) {
        const id = plainId(entry?.['slug']);
        if (!entry || !id || entry['visibility'] === 'hide') {
            continue;
        }
        const levels = Array.isArray(entry['supported_reasoning_levels']) ? entry['supported_reasoning_levels'].map((level) => plainId(record(level)?.['effort'])).filter((level) => level !== undefined) : [];
        models.push({id, ...(levels.length ? {efforts: levels} : {})});
    }
    return models;
}

/** Model ids under `modelProviders` and `model.name` in the user's and the project's Qwen settings. */
export function qwenModels(qwenHome?: string, workdir?: string): CatalogModel[] {
    const ids: string[] = [];
    for (const path of [join(qwenHome ?? join(homedir(), '.qwen'), 'settings.json'), join(resolve(workdir ?? process.cwd()), '.qwen', 'settings.json')]) {
        const settings = record(readJson(path));
        const providers = record(settings?.['modelProviders']) ?? {};
        for (const provider of Object.values(providers)) {
            const list = Array.isArray(provider) ? provider : record(provider)?.['models'];
            for (const model of Array.isArray(list) ? list : []) {
                const id = plainId(record(model)?.['id']);
                if (id) {
                    ids.push(id);
                }
            }
        }
        const name = plainId(record(settings?.['model'])?.['name']);
        if (name) {
            ids.push(name);
        }
    }
    return [...new Set(ids)].map((id) => ({id}));
}

export function localModelCatalog(options: CatalogOptions = {}): ModelCatalog {
    const models = (runtime: ReceiverRuntimeName): CatalogModel[] => {
        if (runtime === 'codex') {
            return codexModels(options.codexHome);
        }
        return runtime === 'claude' ? CLAUDE_MODELS : qwenModels(options.qwenHome, options.workdir);
    };
    return {
        models,
        efforts: (runtime, model) => (model === undefined ? undefined : models(runtime).find((entry) => entry.id === model)?.efforts) ?? RUNTIME_EFFORTS[runtime],
    };
}
