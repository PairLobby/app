//! Stopping a runtime that runs as a child process. On Unix each runtime gets its
//! own process group, so stopping it also stops whatever it started (its MCP
//! tool server, for example) instead of leaving orphans behind. On Windows,
//! process-tree termination uses `taskkill /T /F`.

import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';

export const OWN_PROCESS_GROUP = process.platform !== 'win32';

/** How long a runtime has to honour an interrupt before it is stopped; tests shorten it. */
export const INTERRUPT_GRACE_MS = Number(process.env['PAIRLOBBY_INTERRUPT_GRACE_MS'] ?? 10_000);

export function taskkillArgs(pid: number): string[] {
    return ['/pid', String(pid), '/T', '/F'];
}

export function signalTree(child: ChildProcess, signal: NodeJS.Signals): void {
    if (process.platform === 'win32' && child.pid) {
        try {
            const killer = spawn('taskkill', taskkillArgs(child.pid), {stdio: 'ignore', windowsHide: true});
            killer.on('error', () => {
                try {
                    child.kill(signal);
                } catch {
                    // The process is already gone.
                }
            });
            killer.unref();
            return;
        } catch {
            // Fall back to signalling the child directly.
        }
    }
    try {
        if (OWN_PROCESS_GROUP && child.pid) {
            process.kill(-child.pid, signal);
            return;
        }
    } catch {
        // The group is already gone, or the platform refused; fall back to the child alone.
    }
    try {
        child.kill(signal);
    } catch {
        // The process is already gone.
    }
}

/** Resolves true if `done` settles within `ms`, false otherwise. */
export function within(done: Promise<unknown>, ms: number): Promise<boolean> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), ms);
        timer.unref();
        void done.then(() => {
            clearTimeout(timer);
            resolve(true);
        }, () => {
            clearTimeout(timer);
            resolve(true);
        });
    });
}

/**
 * Asks a stream-JSON runtime to interrupt its turn, then escalates until the
 * process has exited. Exit is the confirmation: with no shell tool, nothing it
 * started outlives its process group.
 */
export async function interruptProcess(child: ChildProcess, closed: Promise<void>, requestId: string, forcing: () => void = () => {}): Promise<{exited: boolean; forced: boolean}> {
    try {
        child.stdin?.write(JSON.stringify({type: 'control_request', request_id: requestId, request: {subtype: 'interrupt'}}) + '\n');
    } catch {
        // A closed stdin means the process is already ending.
    }
    if (await within(closed, INTERRUPT_GRACE_MS)) {
        return {exited: true, forced: false};
    }
    // Recorded before the signal, so whoever sees the exit knows it was forced.
    forcing();
    signalTree(child, 'SIGTERM');
    if (await within(closed, 5000)) {
        return {exited: true, forced: true};
    }
    signalTree(child, 'SIGKILL');
    return {exited: await within(closed, 5000), forced: true};
}
