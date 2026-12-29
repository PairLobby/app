import {accessSync, constants, readFileSync, realpathSync, statSync} from 'node:fs';
import {basename, delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep} from 'node:path';

type RuntimeCommand = {file: string; args: string[]};

const packages = new Map([
    ['codex', '@openai/codex'],
    ['claude', '@anthropic-ai/claude-code'],
    ['qwen', '@qwen-code/qwen-code']
]);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fileOnDisk(path: string): string | undefined {
    try {
        return statSync(path).isFile() ? realpathSync(path) : undefined;
    } catch {
        return undefined;
    }
}

/** npm puts shims next to node_modules for global installs and in node_modules/.bin for local ones. */
function npmEntry(directory: string, runtime: string): string | undefined {
    const packageName = packages.get(runtime);
    if (!packageName) {
        return undefined;
    }

    const modules = basename(directory).toLowerCase() === '.bin' ? dirname(directory) : join(directory, 'node_modules');
    try {
        const root = realpathSync(join(modules, packageName));
        const manifest: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
        if (!isRecord(manifest) || manifest.name !== packageName) {
            return undefined;
        }
        const bin = isRecord(manifest.bin) ? manifest.bin[runtime] : manifest.bin;
        if (typeof bin !== 'string' || !bin || isAbsolute(bin)) {
            return undefined;
        }

        const target = fileOnDisk(resolve(root, bin));
        if (!target || !/\.(?:exe|[cm]?js)$/i.test(target)) {
            return undefined;
        }
        const path = relative(root, target);
        if (isAbsolute(path) || path === '..' || path.startsWith('..' + sep)) {
            return undefined;
        }
        return target;
    } catch {
        // A stale launcher must not prevent discovery later on PATH.
        return undefined;
    }
}

function windowsEntry(directory: string, name: string, runtime: string): string | undefined {
    const extension = extname(name).toLowerCase();
    const path = join(directory, name);
    if (extension === '.exe' || extension === '.com' || /^\.[cm]?js$/.test(extension)) {
        return fileOnDisk(path);
    }
    if (!extension) {
        const native = fileOnDisk(path + '.exe') ?? fileOnDisk(path + '.com');
        if (native) {
            return native;
        }
    }

    // A saved preflight path may name npm's extensionless POSIX script.
    // Never pass provider prompts or CLI arguments through cmd.exe or PowerShell.
    if (basename(name, extname(name)).toLowerCase() !== runtime || !['', '.cmd', '.ps1'].includes(extension)) {
        return undefined;
    }
    const shim = extension ? fileOnDisk(path) : fileOnDisk(path + '.cmd') ?? fileOnDisk(path + '.ps1') ?? fileOnDisk(path);
    return shim ? npmEntry(directory, runtime) : undefined;
}

export function runtimeExecutable(runtime: string, command = runtime, platform: NodeJS.Platform = process.platform, searchPath = process.env['PATH'] ?? ''): string | undefined {
    const explicit = isAbsolute(command) || command.includes('/') || (platform === 'win32' && command.includes('\\'));
    if (platform === 'win32') {
        if (explicit) {
            return windowsEntry(dirname(resolve(command)), basename(command), runtime);
        }
        for (const entry of searchPath.split(';')) {
            const directory = entry.trim().replace(/^"(.*)"$/, '$1');
            if (!directory) {
                continue;
            }
            const candidate = windowsEntry(directory, command, runtime);
            if (candidate) {
                return candidate;
            }
        }
        return undefined;
    }

    const candidates = explicit ? [resolve(command)] : searchPath.split(delimiter).map((directory) => resolve(directory, command));
    for (const candidate of candidates) {
        try {
            accessSync(candidate, constants.X_OK);
            if (statSync(candidate).isFile()) {
                return realpathSync(candidate);
            }
        } catch {
            // Try the next PATH entry.
        }
    }
    return undefined;
}

export function runtimeCommand(runtime: string, executable: string | undefined, args: string[], platform: NodeJS.Platform = process.platform): RuntimeCommand {
    if (platform !== 'win32') {
        return {file: executable ?? runtime, args};
    }
    const file = runtimeExecutable(runtime, executable, platform);
    if (!file) {
        throw new Error(`${runtime} is not on PATH as a Windows executable or a supported npm installation. Check the CLI installation and restart this receiver.`);
    }
    if (/\.[cm]?js$/i.test(file)) {
        return {file: process.execPath, args: [file, ...args]};
    }
    return {file, args};
}
