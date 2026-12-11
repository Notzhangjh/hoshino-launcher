/**
 * Local account vault: Microsoft accounts and offline profiles in one file.
 *
 * The renderer only ever receives AccountInfo; access/refresh tokens stay in
 * data/accounts.json and are never serialized into an API response.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AccountInfo } from '../../shared/types.js';
import { DATA_DIR, ensureDir } from '../config.js';
import { isValidPlayerName, offlineUuid } from './auth.js';

export type AccountType = 'microsoft' | 'offline';

export interface AccountRecord {
  version: 2;
  id: string;
  type: AccountType;
  name: string;
  uuid: string;
  accessToken?: string;
  refreshToken?: string;
  /** Microsoft access token expiry, ISO. Offline accounts have none. */
  expiresAt?: string;
  obtainedAt: string;
  xuid?: string;
}

interface AccountStore {
  version: 2;
  activeId: string | null;
  accounts: AccountRecord[];
}

const STORE_FILE = path.join(DATA_DIR, 'accounts.json');
const LEGACY_FILE = path.join(DATA_DIR, 'account.json');

export class AccountError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 400, code = 'ACCOUNT_ERROR') {
    super(message);
    this.name = 'AccountError';
    this.status = status;
    this.code = code;
  }
}

let cache: AccountStore | undefined;

function isRecord(value: unknown): value is AccountRecord {
  const v = value as Partial<AccountRecord> | null;
  return (
    !!v &&
    typeof v.id === 'string' &&
    (v.type === 'microsoft' || v.type === 'offline') &&
    typeof v.name === 'string' &&
    typeof v.uuid === 'string'
  );
}

function recordId(type: AccountType, uuid: string) {
  return `${type}:${uuid}`;
}

function normalize(value: unknown): AccountStore {
  const parsed = value as Partial<AccountStore> | null;
  const accounts = Array.isArray(parsed?.accounts) ? parsed.accounts.filter(isRecord) : [];
  const seen = new Set<string>();
  const unique: AccountRecord[] = [];
  for (const account of accounts) {
    const id = account.id || recordId(account.type, account.uuid);
    if (seen.has(id)) continue;
    seen.add(id);
    unique.push({
      ...account,
      version: 2,
      id,
      name: String(account.name),
      uuid: String(account.uuid),
      obtainedAt: account.obtainedAt || new Date().toISOString(),
    });
  }
  let activeId = typeof parsed?.activeId === 'string' ? parsed.activeId : null;
  if (!activeId || !unique.some((a) => a.id === activeId)) activeId = unique[0]?.id ?? null;
  return { version: 2, activeId, accounts: unique };
}

/** Import the single-account file used by 0.2.7 and earlier. */
function migrateLegacy(): AccountStore | null {
  try {
    const raw = JSON.parse(fs.readFileSync(LEGACY_FILE, 'utf8')) as {
      name?: string;
      uuid?: string;
      accessToken?: string;
      refreshToken?: string;
      expiresAt?: string;
      obtainedAt?: string;
      xuid?: string;
    };
    if (!raw.name || !raw.uuid || !raw.accessToken || !raw.refreshToken) return null;
    const record: AccountRecord = {
      version: 2,
      id: recordId('microsoft', raw.uuid),
      type: 'microsoft',
      name: raw.name,
      uuid: raw.uuid,
      accessToken: raw.accessToken,
      refreshToken: raw.refreshToken,
      expiresAt: raw.expiresAt || new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      obtainedAt: raw.obtainedAt || new Date().toISOString(),
      xuid: raw.xuid,
    };
    const store: AccountStore = { version: 2, activeId: record.id, accounts: [record] };
    writeStore(store);
    try {
      fs.renameSync(LEGACY_FILE, `${LEGACY_FILE}.migrated`);
    } catch {
      /* keep the old file if it cannot be renamed; accounts.json wins from now on */
    }
    return store;
  } catch {
    return null;
  }
}

function loadStore(): AccountStore {
  if (cache) return cache;
  try {
    const raw = JSON.parse(fs.readFileSync(STORE_FILE, 'utf8')) as unknown;
    cache = normalize(raw);
    return cache;
  } catch {
    const migrated = migrateLegacy();
    if (migrated) {
      cache = migrated;
      return cache;
    }
    cache = { version: 2, activeId: null, accounts: [] };
    return cache;
  }
}

function writeStore(store: AccountStore) {
  ensureDir(path.dirname(STORE_FILE));
  const tmp = `${STORE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, STORE_FILE);
  cache = store;
}

export function toAccountInfo(record: AccountRecord): AccountInfo {
  return {
    id: record.id,
    type: record.type,
    name: record.name,
    uuid: record.uuid,
    avatarUrl:
      record.type === 'microsoft'
        ? `https://mc-heads.net/avatar/${record.uuid}/64`
        : undefined,
    expiresAt: record.expiresAt,
  };
}

export function listAccountInfos(): { accounts: AccountInfo[]; activeId: string | null } {
  const store = loadStore();
  const activeId = store.activeId ?? store.accounts[0]?.id ?? null;
  return {
    accounts: store.accounts.map(toAccountInfo),
    activeId,
  };
}

export function activeAccountInfo(): AccountInfo | null {
  const store = loadStore();
  const active = store.accounts.find((a) => a.id === store.activeId);
  return active ? toAccountInfo(active) : null;
}

export function getActiveAccountRecord(): AccountRecord | null {
  const store = loadStore();
  return store.accounts.find((a) => a.id === store.activeId) ?? store.accounts[0] ?? null;
}

export function getAccountRecord(id: string): AccountRecord | null {
  return loadStore().accounts.find((a) => a.id === id) ?? null;
}

export function upsertMicrosoftAccount(
  data: Omit<AccountRecord, 'version' | 'id' | 'type'> & { uuid: string }
): AccountRecord {
  const store = loadStore();
  const id = recordId('microsoft', data.uuid);
  const existing = store.accounts.find((a) => a.id === id);
  const record: AccountRecord = {
    ...existing,
    ...data,
    version: 2,
    id,
    type: 'microsoft',
    name: data.name,
    uuid: data.uuid,
    obtainedAt: existing?.obtainedAt || data.obtainedAt || new Date().toISOString(),
  };
  if (existing) {
    store.accounts = store.accounts.map((a) => (a.id === id ? record : a));
  } else {
    store.accounts.push(record);
  }
  store.activeId = id;
  writeStore(store);
  return record;
}

export function updateAccountRecord(record: AccountRecord): AccountRecord {
  const store = loadStore();
  store.accounts = store.accounts.map((a) => (a.id === record.id ? record : a));
  writeStore(store);
  return record;
}

export function addOfflineAccount(rawName: string): AccountRecord {
  const name = String(rawName ?? '').trim();
  if (!isValidPlayerName(name)) {
    throw new AccountError('离线名只能使用 1–16 位字母、数字或下划线', 400, 'INVALID_NAME');
  }
  const uuid = offlineUuid(name);
  const id = recordId('offline', uuid);
  const store = loadStore();
  let record = store.accounts.find((a) => a.id === id);
  if (!record) {
    record = {
      version: 2,
      id,
      type: 'offline',
      name,
      uuid,
      obtainedAt: new Date().toISOString(),
    };
    store.accounts.push(record);
  }
  store.activeId = id;
  writeStore(store);
  return record;
}

export function setActiveAccount(id: string): AccountRecord {
  const store = loadStore();
  const record = store.accounts.find((a) => a.id === id);
  if (!record) throw new AccountError('账户不存在', 404, 'ACCOUNT_NOT_FOUND');
  store.activeId = id;
  writeStore(store);
  return record;
}

export function removeAccount(id: string): void {
  const store = loadStore();
  const index = store.accounts.findIndex((a) => a.id === id);
  if (index < 0) return;
  store.accounts.splice(index, 1);
  if (store.activeId === id) store.activeId = store.accounts[0]?.id ?? null;
  writeStore(store);
}

export function removeActiveAccount(): void {
  const store = loadStore();
  if (store.activeId) removeAccount(store.activeId);
}

/** Called when a Microsoft refresh token is no longer usable. */
export function dropMicrosoftAccount(id: string): void {
  const record = getAccountRecord(id);
  if (record?.type === 'microsoft') removeAccount(id);
}
