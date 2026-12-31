import {execFile} from 'node:child_process';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';
import {afterEach, beforeEach, expect, test, vi} from 'vitest';
import {DEFAULT_SETTINGS, LocalStore, PairLobbyClient} from '@pairlobby/client';
import {startServer} from '@pairlobby/local-server';
import type {RunningServer} from '@pairlobby/local-server';
import {SETTING_KEYS, describeSettingValue, deviceSettingsPage, parseSettingValue} from '../src/device-settings.js';
import type {PanelEdit} from '../src/room-panel.js';
import * as manualReceive from '../src/manual-receive.js';

type CreatedJson = {roomId: string; sessionId: string};

const execute = promisify(execFile);
let directory: string;
let server: RunningServer;

beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), 'pairlobby-device-settings-'));
    server = await startServer({port: 0, dataFile: join(directory, 'relay.sqlite')});
});

afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
    rmSync(directory, {recursive: true, force: true});
});

async function cli(args: string[]): Promise<string> {
    const {stdout} = await execute(process.execPath, [resolve('packages/cli/dist/main.js'), ...args], {env: {...process.env, PAIRLOBBY_DATA_DIR: join(directory, 'client'), PAIRLOBBY_NO_UPDATE_CHECK: '1'}, timeout: 15_000});
    return stdout;
}

test('test_setting_values_accept_short_names_and_reject_others', () => {
    const invites = SETTING_KEYS['default-invites']!;
    expect(parseSettingValue('default-invites', invites, 'observer')).toBe('guest');
    expect(parseSettingValue('default-invites', invites, 'visitor')).toBe('guest');
    expect(parseSettingValue('default-invites', invites, 'Member')).toBe('member');
    expect(parseSettingValue('default-guest-access', SETTING_KEYS['default-guest-access']!, 'open')).toBe('open_to_guests');
    expect(parseSettingValue('default-reply-mode', SETTING_KEYS['default-reply-mode']!, 'parallel')).toBe('parallel');
    expect(() => parseSettingValue('default-reply-mode', SETTING_KEYS['default-reply-mode']!, 'chaos')).toThrow('sequential or parallel');
    expect(parseSettingValue('default-expiry', SETTING_KEYS['default-expiry']!, 'never')).toBeNull();
    expect(parseSettingValue('managed-task-timeout', SETTING_KEYS['managed-task-timeout']!, '2h')).toBe(7_200_000);
    expect(() => parseSettingValue('managed-task-timeout', SETTING_KEYS['managed-task-timeout']!, 'never')).toThrow('duration');
    expect(describeSettingValue(invites, 'guest')).toBe('Read-only visitors');
    expect(describeSettingValue(SETTING_KEYS['auto-update']!, true)).toBe('On');
});

test('test_network_sharing_takes_off_tailscale_or_lan_and_says_to_restart', async () => {
    const sharing = SETTING_KEYS['network-sharing']!;
    expect(DEFAULT_SETTINGS.relayNetwork).toBe('lan');
    expect(parseSettingValue('network-sharing', sharing, 'Tailscale')).toBe('tailscale');
    expect(() => parseSettingValue('network-sharing', sharing, 'everyone')).toThrow('off or tailscale or lan');
    const {stderr} = await execute(process.execPath, [resolve('packages/cli/dist/main.js'), 'settings', 'network-sharing', 'lan'], {env: {...process.env, PAIRLOBBY_DATA_DIR: join(directory, 'client'), PAIRLOBBY_NO_UPDATE_CHECK: '1'}, timeout: 15_000});
    expect(stderr).toMatch(/network-sharing is now Local network/);
    expect(stderr).toMatch(/restart the relay/);
    expect(new LocalStore(join(directory, 'client')).settings().relayNetwork).toBe('lan');
});

test('test_the_menu_lists_every_setting_and_saves_edits_immediately', async () => {
    const store = new LocalStore(join(directory, 'menu'));
    const page = deviceSettingsPage(store);
    expect(page.rows.map((row) => row.id)).toEqual(['profile-name', ...Object.keys(SETTING_KEYS), 'apply-auto-close', 'settings-sync', 'service-endpoint', 'reset']);
    expect(new Set(page.rows.map((row) => row.section))).toEqual(new Set(['Profile', 'New rooms', 'Terminal', 'Updates', 'Agents', 'Network', 'Reset']));
    const edit = (id: string) => page.rows.find((row) => row.id === id)!.action as PanelEdit;
    expect(edit('default-reply-mode').choices?.map((choice) => choice.value)).toEqual(['sequential', 'parallel']);
    await edit('default-reply-mode').save('parallel');
    await edit('auto-update').save('true');
    await edit('default-expiry').save('24h');
    await edit('managed-task-timeout').save('2h');
    await edit('managed-task-idle-timeout').save('30m');
    await edit('profile-name').save('Hugo');
    expect(store.settings()).toMatchObject({defaultTurnMode: 'parallel', autoUpdate: true, defaultRoomLifetimeMs: 86_400_000, managedTaskIdleMs: 1_800_000, managedTaskTimeoutMs: 7_200_000});
    expect(store.profile().displayName).toBe('Hugo');
    await expect(edit('poll-interval').save('-3')).rejects.toThrow('positive number');
    await expect(edit('managed-task-idle-timeout').save('3h')).rejects.toThrow('absolute timeout');
    await edit('profile-name').save('');
    expect(store.profile().displayName).toBeUndefined();
    expect(deviceSettingsPage(store).rows.find((row) => row.id === 'default-reply-mode')!.value).toBe('Parallel');
});

test('the manual-receive menu permission starts Off and only a user terminal can change it', async () => {
    const store = new LocalStore(join(directory, 'manual-menu'));
    const caller = vi.spyOn(manualReceive, 'manualReceiveCaller').mockReturnValue({interactive: true, agent: false});
    const page = deviceSettingsPage(store);
    const row = page.rows.find((entry) => entry.id === 'allow-manual-receive')!;
    expect(row.value).toBe('Off');
    const edit = row.action as PanelEdit;
    await edit.save('on');
    expect(store.settings().allowManualReceive).toBe(true);
    caller.mockReturnValue({interactive: true, agent: true});
    expect(deviceSettingsPage(store).rows.find((entry) => entry.id === 'allow-manual-receive')!.action).toBeUndefined();
    await expect(edit.save('off')).rejects.toThrow('Agent sessions cannot enable');
    expect(store.settings().allowManualReceive).toBe(true);
    caller.mockReturnValue({interactive: true, agent: false});
    await edit.save('off');
    expect(store.settings().allowManualReceive).toBe(false);
});

test('test_new_rooms_start_with_this_devices_defaults', async () => {
    await cli(['settings', 'default-reply-mode', 'parallel']);
    await cli(['settings', 'default-invites', 'observer']);
    await cli(['settings', 'default-guest-access', 'open']);
    await cli(['settings', 'auto-close', 'idle:2h']);
    const created = JSON.parse(await cli(['create', '--name', 'defaults', '--as', 'owner', '--human', '--server', server.url, '--json'])) as CreatedJson;
    const store = new LocalStore(join(directory, 'client'));
    const client = new PairLobbyClient(server.url);
    const credential = store.credential(created.roomId, created.sessionId)!;
    const room = await client.snapshot(created.roomId, credential);
    expect(room.policy).toMatchObject({inviteRole: 'guest', joinPolicy: 'open_to_guests', autoClose: {mode: 'inactivity', afterMs: 7_200_000}});
    expect((await client.turnQueue(created.roomId, credential)).mode).toBe('parallel');
    // A device that never chose a room type keeps the protected rooms its visitor access gave it.
    expect(store.settings()).toEqual({...DEFAULT_SETTINGS, defaultRoomType: 'protected', defaultTurnMode: 'parallel', defaultInviteRole: 'guest', defaultGuestAccess: 'open_to_guests', defaultAutoClose: 'idle:2h'});
});

test('room destination and same-account entry are separate from public admission', async () => {
    const store = new LocalStore(join(directory, 'client'));
    expect(store.settings()).toMatchObject({relayNetwork: 'lan', defaultRoomLocation: 'local', defaultRoomType: 'private', sameAccountJoin: true});
    await cli(['settings', 'default-room-location', 'online']);
    await cli(['settings', 'same-account-join', 'off']);
    expect(store.settings()).toMatchObject({defaultRoomLocation: 'online', sameAccountJoin: false, defaultRoomType: 'private'});
    const created = JSON.parse(await cli(['create', '--name', 'override', '--as', 'owner', '--human', '--server', server.url, '--json'])) as CreatedJson;
    expect(store.room(created.roomId)?.serverUrl).toBe(server.url);
    expect(store.resetSettings()).toMatchObject({defaultRoomLocation: 'local', sameAccountJoin: true});
    expect(store.settings()).toEqual(DEFAULT_SETTINGS);
});

test('test_new_rooms_get_the_default_room_type_unless_type_is_given', async () => {
    const store = new LocalStore(join(directory, 'client'));
    expect(store.settings().defaultRoomType).toBe('private');
    expect(parseSettingValue('default-room-type', SETTING_KEYS['default-room-type']!, 'Public')).toBe('public');
    expect(() => parseSettingValue('default-room-type', SETTING_KEYS['default-room-type']!, 'secret')).toThrow('default-room-type takes public or protected or private or personal, not "secret"');
    expect(describeSettingValue(SETTING_KEYS['default-room-type']!, 'protected')).toBe('Protected');

    await cli(['settings', 'default-room-type', 'public']);
    const client = new PairLobbyClient(server.url);
    const typeOf = async (created: CreatedJson) => (await client.snapshot(created.roomId, store.credential(created.roomId, created.sessionId)!)).policy.type;
    const open = JSON.parse(await cli(['create', '--name', 'open', '--as', 'owner', '--human', '--server', server.url, '--json'])) as CreatedJson;
    expect(await typeOf(open)).toBe('public');
    const closed = JSON.parse(await cli(['create', '--name', 'closed', '--as', 'owner', '--human', '--type', 'private', '--server', server.url, '--json'])) as CreatedJson;
    expect(await typeOf(closed)).toBe('private');

    // An explicit choice no longer follows visitor access.
    await cli(['settings', 'default-guest-access', 'open']);
    expect(store.settings().defaultRoomType).toBe('public');
});

test('test_private_and_public_only_apply_to_online_rooms', async () => {
    await expect(cli(['create', '--name', 'local', '--public', '--server', server.url])).rejects.toMatchObject({stderr: expect.stringContaining('apply to online rooms')});
    await expect(cli(['create', 'online', '--name', 'both', '--private', '--public'])).rejects.toMatchObject({stderr: expect.stringContaining('either --private or --public')});
});
