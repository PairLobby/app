import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';

import {afterEach, beforeEach, expect, test} from 'vitest';
import {PairLobbyClient} from '@pairlobby/client';
import {MemoryObjectStore} from '@pairlobby/fixtures';
import {FILE_CHUNK_BYTES, newCredential, newId} from '@pairlobby/protocol';
import {RoomService} from '@pairlobby/server-core';

import {startServer} from '../src/server.js';
import {SqliteRoomStore} from '../src/sqlite-store.js';

type Room = {service: RoomService; roomId: string; alice: string};

let directory: string;
let objects: MemoryObjectStore;
let store: SqliteRoomStore;

beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pairlobby-file-objects-'));
    objects = new MemoryObjectStore();
    store = new SqliteRoomStore(join(directory, 'relay.sqlite'), {objects});
});

afterEach(() => {
    store.close();
    rmSync(directory, {recursive: true, force: true});
});

async function room(on: SqliteRoomStore): Promise<Room> {
    const service = new RoomService(on);
    const alice = newCredential('participant');
    const created = await service.createRoom({name: 'objects', displayName: 'alice', kind: 'human', participantCredential: alice, controllerCredential: newCredential('controller')});
    return {service, roomId: created.roomId, alice};
}

function count(table: string): number {
    const database = new DatabaseSync(join(directory, 'relay.sqlite'));
    try {
        return Number((database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as {n: number}).n);
    } finally {
        database.close();
    }
}

function patterned(size: number): Uint8Array {
    return Uint8Array.from({length: size}, (_, index) => index % 251);
}

async function readAll(body: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    return new Uint8Array(await new Response(body).arrayBuffer());
}

test('test_file_bytes_live_in_the_object_store_and_sqlite_keeps_only_records', async () => {
    const {service, roomId, alice} = await room(store);
    const small = await service.uploadFile(roomId, alice, {name: 'small.txt', mediaType: 'text/plain', bytes: new TextEncoder().encode('hello')});
    const large = patterned(FILE_CHUNK_BYTES * 2 + 17);
    const streamed = await service.uploadFileStream(roomId, alice, {name: 'large.bin', mediaType: 'application/octet-stream', size: large.byteLength, body: new Response(large).body!});
    await service.send(roomId, alice, {type: 'message', payload: {text: 'files', priority: 'normal', attachments: [small, streamed]}, idempotencyKey: newId('event')});

    expect(count('file_chunks')).toBe(0);
    expect(count('file_objects')).toBe(4);
    expect(count('object_garbage')).toBe(0);
    expect([...objects.objects.keys()].every((key) => key.startsWith(`rooms/${roomId}/files/`))).toBe(true);
    expect(new TextDecoder().decode((await service.downloadFile(roomId, alice, small.fileId)).bytes)).toBe('hello');
    // Compared as buffers: an element-by-element toEqual on 2 MB takes seconds.
    expect(Buffer.from(await readAll((await service.downloadFileStream(roomId, alice, streamed.fileId)).body)).equals(Buffer.from(large))).toBe(true);

    // A room handed to another relay carries the bytes, not the keys.
    const chunks = [];
    for await (const record of store.transferOut(roomId)) {
        if (record.kind === 'file-chunk') {
            chunks.push(record);
        }
    }
    expect(chunks.length).toBe(4);

    expect((await service.deleteFile(roomId, alice, streamed.fileId)).removed).toBe(true);
    expect((await store.sweepObjects()).failed).toBe(0);
    expect(objects.objects.size).toBe(1);
    await store.deleteRoom(roomId);
    await store.sweepObjects();
    expect(objects.objects.size).toBe(0);
    expect(count('file_objects')).toBe(0);
});

test('test_an_upload_whose_record_never_commits_leaves_no_object_behind', async () => {
    const {service, roomId, alice} = await room(store);
    objects.failNextPut = true;
    await expect(service.uploadFile(roomId, alice, {name: 'lost.txt', mediaType: 'text/plain', bytes: new Uint8Array([1, 2, 3])})).rejects.toThrow('did not answer');
    expect(count('files')).toBe(0);
    // The object was written before the failure; the sweep that follows a failed upload removes it.
    await store.sweepObjects();
    expect(objects.objects.size).toBe(0);
    expect(count('object_garbage')).toBe(0);
});

test('test_a_crashed_upload_is_swept_only_after_its_grace_period', async () => {
    const {service, roomId, alice} = await room(store);
    const attachment = await service.uploadFile(roomId, alice, {name: 'kept.txt', mediaType: 'text/plain', bytes: new Uint8Array([7])});
    const database = new DatabaseSync(join(directory, 'relay.sqlite'));
    database.prepare('INSERT INTO object_garbage (object_key, after) VALUES (?, ?)').run('rooms/x/files/y/0-crashed', Date.now() + 60_000);
    database.close();
    objects.objects.set('rooms/x/files/y/0-crashed', new Uint8Array([1]));
    expect((await store.sweepObjects()).deleted).toBe(0);
    expect((await store.sweepObjects(Date.now() + 120_000)).deleted).toBe(1);
    expect(objects.objects.has('rooms/x/files/y/0-crashed')).toBe(false);
    expect((await service.downloadFile(roomId, alice, attachment.fileId)).bytes).toEqual(new Uint8Array([7]));
});

test('test_files_stored_before_objects_were_turned_on_stay_readable_and_the_reverse_says_why', async () => {
    store.close();
    store = new SqliteRoomStore(join(directory, 'relay.sqlite'));
    const {service, roomId, alice} = await room(store);
    const before = await service.uploadFile(roomId, alice, {name: 'before.txt', mediaType: 'text/plain', bytes: new Uint8Array([1, 2])});
    store.close();

    store = new SqliteRoomStore(join(directory, 'relay.sqlite'), {objects});
    const withObjects = new RoomService(store);
    const after = await withObjects.uploadFile(roomId, alice, {name: 'after.txt', mediaType: 'text/plain', bytes: new Uint8Array([3, 4])});
    expect((await withObjects.downloadFile(roomId, alice, before.fileId)).bytes).toEqual(new Uint8Array([1, 2]));
    expect((await withObjects.downloadFile(roomId, alice, after.fileId)).bytes).toEqual(new Uint8Array([3, 4]));
    store.close();

    store = new SqliteRoomStore(join(directory, 'relay.sqlite'));
    await expect(new RoomService(store).downloadFile(roomId, alice, after.fileId)).rejects.toThrow('not configured with');
});

test('test_a_relay_started_with_file_objects_stores_uploads_there', async () => {
    store.close();
    const relayObjects = new MemoryObjectStore();
    const relay = await startServer({port: 0, dataFile: join(directory, 'served.sqlite'), fileObjects: {objects: relayObjects}});
    const client = new PairLobbyClient(relay.url);
    try {
        const room = await client.createRoom('served', {displayName: 'owner', kind: 'human'});
        const attachment = await client.uploadFile(room.roomId, room.participantCredential, 'notes.txt', new TextEncoder().encode('kept in the bucket'), 'text/plain');
        expect(relayObjects.objects.size).toBe(1);
        expect(new TextDecoder().decode(await client.downloadFile(room.roomId, room.participantCredential, attachment.fileId))).toBe('kept in the bucket');
    } finally {
        client.closeLive();
        await relay.close();
        store = new SqliteRoomStore(join(directory, 'relay.sqlite'), {objects});
    }
});
