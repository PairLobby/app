//! The relay kernel's compatibility version, `major.minor`, which every relay reports as
//! `kernel` in `GET /v1/server`. The major is the protocol version; the minor goes up with
//! every change a client or relay can see on the wire. PROTOCOL-COMPAT.md has the policy.

import {PROTOCOL_VERSION} from './events.js';

export const KERNEL_MINOR = 0;
export const KERNEL_VERSION = `${PROTOCOL_VERSION}.${KERNEL_MINOR}`;

export type KernelVersion = {major: number; minor: number};

export function parseKernelVersion(value: string | undefined): KernelVersion | undefined {
    const match = /^(\d{1,4})\.(\d{1,4})$/.exec(value ?? '');
    if (!match) {
        return undefined;
    }
    return {major: Number(match[1]), minor: Number(match[2])};
}

/** Minors `deployed` is behind `current`: negative when ahead, undefined when unknown or another major. */
export function kernelLag(current: string, deployed: string | undefined): number | undefined {
    const ours = parseKernelVersion(current);
    const theirs = parseKernelVersion(deployed);
    if (!ours || !theirs || ours.major !== theirs.major) {
        return undefined;
    }
    return ours.minor - theirs.minor;
}
