//! Relay settings from flags and the environment, shared by `pairlobby serve` and
//! `pairlobby-relay`. A container or a service manager configures the relay through
//! PAIRLOBBY_* variables; a flag wins over its variable. Nothing here opens a database,
//! so a command can check its settings without loading the relay.

import {readFileSync, statSync} from 'node:fs';

import {LIMIT_VARIABLES, ROOM_LIMIT_VARIABLES, RelaySettingsError, relayPolicySettings, wholeSettingNumber as wholeNumber} from '@pairlobby/server-core';
import type {ReceiptMode} from '@pairlobby/protocol';
import type {AdmissionLimits, RoomLimits} from '@pairlobby/server-core';

import type {RequestLogMode} from './request-log.js';

export {RelaySettingsError} from '@pairlobby/server-core';
export type {RoomLimits} from '@pairlobby/server-core';

export type RelayFlags = {host?: string; port?: string; publicUrl?: string; trustedProxyHeader?: string; requestLog?: string; backup?: string; noRestore?: boolean; proxyIsAccessGate?: boolean; files?: string};

export type RelayEnvironment = Record<string, string | undefined>;

export type RelaySettings = {
    host?: string;
    port?: number;
    publicUrl?: string;
    trustedProxyHeader?: string;
    /** The proxy in front of the relay is the access gate: everyone it lets through may join rooms by name. */
    proxyIsAccessGate?: boolean;
    createToken?: string;
    /** The members file: one JSON line per person who logs in with their own token. */
    membersFile?: string;
    /** False when the create token no longer logs people in, so every login names a member. */
    teamTokenLogin?: boolean;
    /** Exact Host values to accept beyond the relay's own, such as an internal DNS name. */
    allowedHosts: string[];
    limits: Partial<AdmissionLimits>;
    /** Caps every new room gets; unset ones keep the built-in defaults. */
    roomLimits: Partial<RoomLimits>;
    requestLog?: RequestLogMode;
    /** With the request log on, requests at least this slow are logged as warnings; unset uses 1000. */
    slowRequestMs?: number;
    /** Turns on `GET /metrics` for callers sending this token. */
    metricsToken?: string;
    /** How plain receipts are kept; unset keeps the relay's default, `both`. */
    receiptMode?: ReceiptMode;
    backup?: RelayBackupSettings;
    /** Where attached files' bytes go instead of the database. */
    files?: RelayFilesSettings;
    /** What `GET /.well-known/pairlobby.json` says, and whether the relay offers token-mode login. */
    discovery: RelayDiscovery;
};

/** How the relay describes itself to `pairlobby setup`. Token mode makes the create token double as the team login. */
export type RelayDiscovery = {loginMode: 'token' | 'none'; name?: string; loginHelp?: string; supportUrl?: string};

/** Where and how often to copy the database. */
export type RelayBackupSettings = {location: BackupLocation; intervalMs: number; keep: number; restore: boolean};

/** An S3 or R2 bucket for file bytes; records and quotas stay in the database. */
export type RelayFilesSettings = {bucket: string; prefix: string; endpoint?: string};

export type BackupLocation = {kind: 'folder'; path: string} | {kind: 's3'; bucket: string; prefix: string};

type Source = {flag?: string; variable: string};

const DISCOVERY_VARIABLES = ['PAIRLOBBY_DISCOVERY_NAME', 'PAIRLOBBY_LOGIN_MODE', 'PAIRLOBBY_LOGIN_HELP', 'PAIRLOBBY_SUPPORT_URL', 'PAIRLOBBY_MEMBERS_FILE', 'PAIRLOBBY_TEAM_TOKEN_LOGIN'];

/** Every variable `serve` reads, for help text and documentation. */
export const RELAY_VARIABLES = ['PAIRLOBBY_HOST', 'PAIRLOBBY_PORT', 'PAIRLOBBY_DATA_DIR', 'PAIRLOBBY_PUBLIC_URL', 'PAIRLOBBY_TRUSTED_PROXY_HEADER', 'PAIRLOBBY_PROXY_IS_ACCESS_GATE', 'PAIRLOBBY_ALLOWED_HOSTS', 'PAIRLOBBY_CREATE_TOKEN', 'PAIRLOBBY_CREATE_TOKEN_FILE', 'PAIRLOBBY_REQUEST_LOG', 'PAIRLOBBY_SLOW_REQUEST_MS', 'PAIRLOBBY_METRICS_TOKEN', 'PAIRLOBBY_METRICS_TOKEN_FILE', 'PAIRLOBBY_RECEIPT_MODE', 'PAIRLOBBY_BACKUP', 'PAIRLOBBY_BACKUP_INTERVAL', 'PAIRLOBBY_BACKUP_KEEP', 'PAIRLOBBY_BACKUP_S3_ENDPOINT', 'PAIRLOBBY_NO_RESTORE', 'PAIRLOBBY_FILES', 'PAIRLOBBY_FILES_S3_ENDPOINT', ...DISCOVERY_VARIABLES, ...Object.values(LIMIT_VARIABLES), ...ROOM_LIMIT_VARIABLES.map(({variable}) => variable)];

function described({flag, variable}: Source): string {
    return flag ? `--${flag} (${variable})` : variable;
}

/** A flag, else its variable; an empty variable counts as unset. */
function pick(flag: string | undefined, environment: RelayEnvironment, variable: string): string | undefined {
    return flag ?? (environment[variable]?.trim() || undefined);
}

export function parsePublicUrl(value: string, source: Source = {flag: 'public-url', variable: 'PAIRLOBBY_PUBLIC_URL'}): string {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new RelaySettingsError(`${described(source)} must be a full address such as https://laptop.tailnet.ts.net, not "${value}"`);
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
        throw new RelaySettingsError(`${described(source)} must be an http(s) origin with no path, credentials, query or fragment`);
    }
    return url.origin;
}

/** The token from the variable, or from a file only its owner can read; never both, never from a flag. */
/** A secret from `<NAME>` or the owner-only file `<NAME>_FILE`, never both. */
function secretSetting(environment: RelayEnvironment, name: string, what: string): string | undefined {
    const inline = environment[name] || undefined;
    const file = environment[`${name}_FILE`]?.trim() || undefined;
    if (inline && file) {
        throw new RelaySettingsError(`set ${name} or ${name}_FILE, not both`);
    }
    if (!file) {
        return inline;
    }
    let mode: number;
    try {
        mode = statSync(file).mode;
    } catch {
        throw new RelaySettingsError(`${name}_FILE names ${file}, which cannot be read`);
    }
    if (process.platform !== 'win32' && (mode & 0o077) !== 0) {
        throw new RelaySettingsError(`${file} must be readable only by its owner: chmod 600 ${file}`);
    }
    const token = readFileSync(file, 'utf8').trim();
    if (!token) {
        throw new RelaySettingsError(`${file} is empty; put the ${what} in it`);
    }
    return token;
}

export function relaySettings(flags: RelayFlags, environment: RelayEnvironment): RelaySettings {
    const host = pick(flags.host, environment, 'PAIRLOBBY_HOST');
    const port = pick(flags.port, environment, 'PAIRLOBBY_PORT');
    const publicUrl = pick(flags.publicUrl, environment, 'PAIRLOBBY_PUBLIC_URL');
    const proxyHeader = pick(flags.trustedProxyHeader, environment, 'PAIRLOBBY_TRUSTED_PROXY_HEADER')?.trim().toLowerCase();
    if (proxyHeader !== undefined && !/^[a-z0-9-]+$/.test(proxyHeader)) {
        throw new RelaySettingsError(`${described({flag: 'trusted-proxy-header', variable: 'PAIRLOBBY_TRUSTED_PROXY_HEADER'})} must be a header name such as x-forwarded-for`);
    }
    const allowedHosts = (environment['PAIRLOBBY_ALLOWED_HOSTS'] ?? '').split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
    for (const value of allowedHosts) {
        if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(value)) {
            throw new RelaySettingsError(`PAIRLOBBY_ALLOWED_HOSTS takes Host values such as relay.internal or relay.internal:8790, not "${value}"`);
        }
    }
    const {limits, roomLimits, receiptMode} = relayPolicySettings(environment);
    const requestLog = pick(flags.requestLog, environment, 'PAIRLOBBY_REQUEST_LOG');
    if (requestLog !== undefined && !['all', 'writes', 'off'].includes(requestLog)) {
        throw new RelaySettingsError(`${described({flag: 'request-log', variable: 'PAIRLOBBY_REQUEST_LOG'})} must be all, writes or off, not "${requestLog}"`);
    }

    const token = secretSetting(environment, 'PAIRLOBBY_CREATE_TOKEN', 'create token');
    const metricsToken = secretSetting(environment, 'PAIRLOBBY_METRICS_TOKEN', 'metrics token');
    const slowRequest = environment['PAIRLOBBY_SLOW_REQUEST_MS']?.trim() || undefined;
    const backup = backupSettings(flags, environment);
    const files = filesSettings(flags, environment);
    const membersFile = environment['PAIRLOBBY_MEMBERS_FILE']?.trim() || undefined;
    const discovery = discoverySettings(environment, token !== undefined, membersFile !== undefined);
    const teamTokenLogin = environment['PAIRLOBBY_TEAM_TOKEN_LOGIN']?.trim().toLowerCase() || undefined;
    if (teamTokenLogin !== undefined && teamTokenLogin !== 'on' && teamTokenLogin !== 'off') {
        throw new RelaySettingsError(`PAIRLOBBY_TEAM_TOKEN_LOGIN must be on or off, not "${teamTokenLogin}"`);
    }
    if (teamTokenLogin === 'off' && !membersFile) {
        throw new RelaySettingsError('PAIRLOBBY_TEAM_TOKEN_LOGIN=off leaves nobody able to log in; set PAIRLOBBY_MEMBERS_FILE as well');
    }
    const proxyGate = environment['PAIRLOBBY_PROXY_IS_ACCESS_GATE']?.trim().toLowerCase();
    if (proxyGate && !['1', 'true', '0', 'false'].includes(proxyGate)) {
        throw new RelaySettingsError(`PAIRLOBBY_PROXY_IS_ACCESS_GATE must be 1 or 0, not "${proxyGate}"`);
    }
    const proxyIsAccessGate = Boolean(flags.proxyIsAccessGate) || proxyGate === '1' || proxyGate === 'true';
    if (proxyIsAccessGate && !publicUrl && !proxyHeader) {
        throw new RelaySettingsError('--proxy-is-access-gate (PAIRLOBBY_PROXY_IS_ACCESS_GATE) says the proxy in front of the relay lets only the right callers through, so it needs --public-url or --trusted-proxy-header');
    }
    return {
        ...(host ? {host} : {}),
        // 0 lets the system choose a free port.
        ...(port ? {port: wholeNumber(port, {flag: 'port', variable: 'PAIRLOBBY_PORT'}, 0, 65_535)} : {}),
        ...(publicUrl ? {publicUrl: parsePublicUrl(publicUrl)} : {}),
        ...(proxyHeader ? {trustedProxyHeader: proxyHeader} : {}),
        ...(proxyIsAccessGate ? {proxyIsAccessGate: true} : {}),
        ...(token ? {createToken: token} : {}),
        ...(membersFile ? {membersFile} : {}),
        ...(teamTokenLogin === 'off' ? {teamTokenLogin: false} : {}),
        allowedHosts,
        limits,
        roomLimits,
        ...(requestLog && requestLog !== 'off' ? {requestLog: requestLog as RequestLogMode} : {}),
        ...(slowRequest ? {slowRequestMs: wholeNumber(slowRequest, {variable: 'PAIRLOBBY_SLOW_REQUEST_MS'}, 1, 3_600_000)} : {}),
        ...(metricsToken ? {metricsToken} : {}),
        ...(receiptMode ? {receiptMode: receiptMode as ReceiptMode} : {}),
        ...(backup ? {backup} : {}),
        ...(files ? {files} : {}),
        discovery
    };
}

/** Plain text shown in someone's terminal: no control characters, bounded length. */
function plainText(value: string, variable: string, maximum: number): string {
    if (value.length > maximum || /[\x00-\x1f\x7f]/.test(value)) {
        throw new RelaySettingsError(`${variable} must be plain text of at most ${maximum} characters, on one line`);
    }
    return value;
}

function discoverySettings(environment: RelayEnvironment, hasCreateToken: boolean, hasMembers: boolean): RelayDiscovery {
    const mode = environment['PAIRLOBBY_LOGIN_MODE']?.trim() || 'none';
    if (mode !== 'token' && mode !== 'none') {
        throw new RelaySettingsError(`PAIRLOBBY_LOGIN_MODE must be token or none, not "${mode}"`);
    }
    if (mode === 'token' && !hasCreateToken && !hasMembers) {
        throw new RelaySettingsError('PAIRLOBBY_LOGIN_MODE=token logs people in with the create token or their own tokens; set PAIRLOBBY_CREATE_TOKEN, PAIRLOBBY_CREATE_TOKEN_FILE or PAIRLOBBY_MEMBERS_FILE');
    }
    if (hasMembers && mode !== 'token') {
        throw new RelaySettingsError('PAIRLOBBY_MEMBERS_FILE gives people their own login; set PAIRLOBBY_LOGIN_MODE=token as well');
    }
    const name = environment['PAIRLOBBY_DISCOVERY_NAME']?.trim();
    const help = environment['PAIRLOBBY_LOGIN_HELP']?.trim();
    const support = environment['PAIRLOBBY_SUPPORT_URL']?.trim();
    if (support) {
        let url: URL | undefined;
        try {
            url = new URL(support);
        } catch {
            url = undefined;
        }
        if (!url || url.protocol !== 'https:' || url.username || url.password) {
            throw new RelaySettingsError(`PAIRLOBBY_SUPPORT_URL must be an https address, not "${support}"`);
        }
    }
    return {
        loginMode: mode,
        ...(name ? {name: plainText(name, 'PAIRLOBBY_DISCOVERY_NAME', 64)} : {}),
        ...(help ? {loginHelp: plainText(help, 'PAIRLOBBY_LOGIN_HELP', 300)} : {}),
        ...(support ? {supportUrl: support} : {})
    };
}

function filesSettings(flags: RelayFlags, environment: RelayEnvironment): RelayFilesSettings | undefined {
    const url = pick(flags.files, environment, 'PAIRLOBBY_FILES');
    const endpoint = environment['PAIRLOBBY_FILES_S3_ENDPOINT']?.trim();
    if (endpoint && !/^https?:\/\/[^/]+\/?$/.test(endpoint)) {
        throw new RelaySettingsError(`PAIRLOBBY_FILES_S3_ENDPOINT must be an http(s) origin such as https://<account>.r2.cloudflarestorage.com, not "${endpoint}"`);
    }
    if (!url) {
        if (endpoint) {
            throw new RelaySettingsError('PAIRLOBBY_FILES_S3_ENDPOINT needs a bucket: set --files (PAIRLOBBY_FILES) to s3://bucket/prefix');
        }
        return undefined;
    }
    const location = parseBackupLocation(url);
    if (location?.kind !== 's3') {
        throw new RelaySettingsError(`${described({flag: 'files', variable: 'PAIRLOBBY_FILES'})} must be s3://bucket/prefix, not "${url}"`);
    }
    return {bucket: location.bucket, prefix: location.prefix, ...(endpoint ? {endpoint} : {})};
}

function backupSettings(flags: RelayFlags, environment: RelayEnvironment): RelayBackupSettings | undefined {
    const url = pick(flags.backup, environment, 'PAIRLOBBY_BACKUP');
    const interval = environment['PAIRLOBBY_BACKUP_INTERVAL']?.trim();
    const keep = environment['PAIRLOBBY_BACKUP_KEEP']?.trim();
    const endpoint = environment['PAIRLOBBY_BACKUP_S3_ENDPOINT']?.trim();
    const noRestore = environment['PAIRLOBBY_NO_RESTORE']?.trim().toLowerCase();
    if (noRestore && !['1', 'true', '0', 'false'].includes(noRestore)) {
        throw new RelaySettingsError(`PAIRLOBBY_NO_RESTORE must be 1 or 0, not "${noRestore}"`);
    }
    if (endpoint && !/^https?:\/\/[^/]+\/?$/.test(endpoint)) {
        throw new RelaySettingsError(`PAIRLOBBY_BACKUP_S3_ENDPOINT must be an http(s) origin such as https://<account>.r2.cloudflarestorage.com, not "${endpoint}"`);
    }
    if (!url) {
        if (interval || keep || endpoint || flags.noRestore) {
            throw new RelaySettingsError('backup settings need a place to back up to: set --backup (PAIRLOBBY_BACKUP) to s3://bucket/prefix or a folder');
        }
        return undefined;
    }
    const location = parseBackupLocation(url);
    if (!location) {
        throw new RelaySettingsError(`${described({flag: 'backup', variable: 'PAIRLOBBY_BACKUP'})} must be s3://bucket/prefix or an absolute folder path, not "${url}"`);
    }
    return {
        location,
        intervalMs: interval ? wholeNumber(interval, {variable: 'PAIRLOBBY_BACKUP_INTERVAL'}, 10, 86_400) * 1000 : 60_000,
        keep: keep ? wholeNumber(keep, {variable: 'PAIRLOBBY_BACKUP_KEEP'}, 1, 10_000) : 48,
        restore: !(flags.noRestore || noRestore === '1' || noRestore === 'true')
    };
}

/** `s3://bucket/prefix` or an absolute folder path (`file://` allowed); null for anything else. */
export function parseBackupLocation(value: string): BackupLocation | null {
    if (value.startsWith('s3://')) {
        const [bucket = '', ...rest] = value.slice('s3://'.length).split('/');
        const prefix = rest.filter(Boolean).join('/');
        return /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) ? {kind: 's3', bucket, prefix: prefix ? `${prefix}/` : ''} : null;
    }
    const path = value.startsWith('file://') ? decodeURIComponent(new URL(value).pathname) : value;
    return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) ? {kind: 'folder', path} : null;
}
