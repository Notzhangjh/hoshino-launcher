/**
 * Offline ("cracked") authentication, matching the vanilla launcher behaviour:
 * uuid = MD5("OfflinePlayer:<name>") with version/variant bits set, token "0",
 * userType "legacy".
 */
import crypto from 'node:crypto';

export interface AuthSession {
  name: string;
  uuid: string;
  accessToken: string;
  userType: 'legacy' | 'msa';
  clientId: string;
  xuid: string;
}

export function isValidPlayerName(name: string): boolean {
  return /^[A-Za-z0-9_]{1,16}$/.test(name);
}

/** Java's UUID.nameUUIDFromBytes(("OfflinePlayer:" + name).getBytes(UTF_8)). */
export function offlineUuid(name: string): string {
  const digest = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  digest[6] = (digest[6] & 0x0f) | 0x30; // version 3
  digest[8] = (digest[8] & 0x3f) | 0x80; // IETF variant
  const hex = digest.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function offlineAuth(rawName: string): AuthSession {
  const name = String(rawName || '').trim().slice(0, 16);
  if (!name) throw new Error('玩家名不能为空');
  return {
    name,
    uuid: offlineUuid(name),
    accessToken: '0',
    userType: 'legacy',
    clientId: '',
    xuid: '',
  };
}
