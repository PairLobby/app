//! An object store in memory, for testing a store that keeps file bytes as objects.

import type {ObjectStore} from '@pairlobby/server-core';

export class MemoryObjectStore implements ObjectStore {
    readonly objects = new Map<string, Uint8Array>();
    /** Makes the next upload fail after the object is written, as a lost response would. */
    failNextPut = false;

    async putObject(key: string, body: Uint8Array): Promise<void> {
        this.objects.set(key, body.slice());
        if (this.failNextPut) {
            this.failNextPut = false;
            throw new Error('the object store did not answer');
        }
    }

    async getObject(key: string): Promise<Uint8Array | null> {
        return this.objects.get(key)?.slice() ?? null;
    }

    async deleteObject(key: string): Promise<void> {
        this.objects.delete(key);
    }
}
