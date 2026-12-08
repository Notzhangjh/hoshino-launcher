/**
 * 微软正版登录（设备码流程）。
 *
 * 使用 Minecraft 官方客户端 ID 走 login.live.com 的 MSA 设备码端点：
 *   1. 用户在 microsoft.com/link 输入 user_code
 *   2. 拿到 MSA access_token / refresh_token
 *   3. 换 Xbox Live → XSTS → Minecraft access_token
 *   4. 拉取 Minecraft 档案并保存到 data/account.json
 *
 * 令牌只保存在本机，不通过 HTTP 接口返回给渲染层。
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AccountInfo, MicrosoftLoginChallenge, MicrosoftLoginStatus } from '../../shared/types.js';
import { DATA_DIR, ensureDir } from '../config.js';
import { offlineAuth, type AuthSession } from './auth.js';

/** Minecraft 官方启动器使用的 MSA 客户端 ID（可在设置里用环境变量覆盖）。 */
const DEFAULT_CLIENT_ID = '00000000402b5328';
const CLIENT_ID = (process.env.HOSHINO_MSA_CLIENT_ID || DEFAULT_CLIENT_ID).trim();

const SCOPE = 'service::user.auth.xboxlive.com::MBI_SSL';
const DEVICE_CODE_URL = 'https://login.live.com/oauth20_connect.srf';
const TOKEN_URL = 'https://login.live.com/oauth20_token.srf';
const XBL_URL = 'https://user.auth.xboxlive.com/user/authenticate';
const XSTS_URL = 'https://xsts.auth.xboxlive.com/xsts/authorize';
const MC_LOGIN_URL = 'https://api.minecraftservices.com/authentication/login_with_xbox';
const MC_PROFILE_URL = 'https://api.minecraftservices.com/minecraft/profile';

const ACCOUNT_FILE = path.join(DATA_DIR, 'account.json');
const REQUEST_TIMEOUT = 15_000;

interface StoredAccount {
  version: 1;
  name: string;
  uuid: string;
  accessToken: string;
  refreshToken: string;
  /** MSA access token 过期时间（ISO）。 */
  expiresAt: string;
  obtainedAt: string;
  xuid?: string;
}

interface PendingSession {
  id: string;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresAt: number;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface XboxResponse {
  Token?: string;
  DisplayClaims?: { xui?: { uhs?: string; xid?: string }[] };
  error?: string;
  message?: string;
}

export class AuthError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status = 400, code?: string) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}

const pending = new Map<string, PendingSession>();
let storedCache: StoredAccount | null | undefined;
let refreshLock: Promise<StoredAccount> | null = null;

function prunePending() {
  const now = Date.now();
  for (const [id, session] of pending) {
    if (session.expiresAt <= now) pending.delete(id);
  }
}

async function postForm(url: string, body: Record<string, string>): Promise<TokenResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body).toString(),
      signal: controller.signal,
    });
    const text = await res.text();
    let data: TokenResponse = {};
    try {
      data = JSON.parse(text) as TokenResponse;
    } catch {
      /* 非 JSON 错误页 */
    }
    if (!res.ok || data.error) {
      const message = data.error_description || data.error || `微软接口返回 ${res.status}`;
      throw new AuthError(message, res.status === 400 ? 400 : 502, data.error || 'MSA_ERROR');
    }
    return data;
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if ((err as Error).name === 'AbortError') throw new AuthError('连接微软登录服务超时，请检查网络后重试', 504, 'MSA_TIMEOUT');
    throw new AuthError(`连接微软登录服务失败：${(err as Error).message}`, 502, 'MSA_NETWORK');
  } finally {
    clearTimeout(timer);
  }
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let data: T & { error?: string; message?: string } = {} as T & { error?: string; message?: string };
    try {
      data = JSON.parse(text) as T & { error?: string; message?: string };
    } catch {
      /* 非 JSON */
    }
    if (!res.ok || data.error) {
      throw new AuthError(data.message || data.error || `Xbox 登录失败（HTTP ${res.status}）`, 502, 'XBOX_ERROR');
    }
    return data;
  } catch (err) {
    if (err instanceof AuthError) throw err;
    if ((err as Error).name === 'AbortError') throw new AuthError('连接 Xbox 登录服务超时', 504, 'XBOX_TIMEOUT');
    throw new AuthError(`连接 Xbox 登录服务失败：${(err as Error).message}`, 502, 'XBOX_NETWORK');
  } finally {
    clearTimeout(timer);
  }
}

async function getJson<T>(url: string, token: string): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      signal: controller.signal,
    });
    const text = await res.text();
    const data = JSON.parse(text) as T & { error?: string; errorMessage?: string };
    if (!res.ok || data.error) {
      throw new AuthError(data.errorMessage || data.error || `Minecraft 档案接口返回 ${res.status}`, 502, 'MC_PROFILE');
    }
    return data;
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new AuthError(`读取 Minecraft 档案失败：${(err as Error).message}`, 502, 'MC_PROFILE');
  } finally {
    clearTimeout(timer);
  }
}

function readStored(): StoredAccount | null {
  if (storedCache !== undefined) return storedCache;
  try {
    const raw = JSON.parse(fs.readFileSync(ACCOUNT_FILE, 'utf8')) as Partial<StoredAccount>;
    if (!raw.accessToken || !raw.refreshToken || !raw.name || !raw.uuid) {
      storedCache = null;
      return null;
    }
    storedCache = {
      version: 1,
      name: String(raw.name),
      uuid: String(raw.uuid),
      accessToken: String(raw.accessToken),
      refreshToken: String(raw.refreshToken),
      expiresAt: String(raw.expiresAt || new Date(Date.now() + 60 * 60 * 1000).toISOString()),
      obtainedAt: String(raw.obtainedAt || new Date().toISOString()),
      xuid: raw.xuid ? String(raw.xuid) : undefined,
    };
    return storedCache;
  } catch {
    storedCache = null;
    return null;
  }
}

function writeStored(account: StoredAccount) {
  ensureDir(path.dirname(ACCOUNT_FILE));
  const tmp = `${ACCOUNT_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(account, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, ACCOUNT_FILE);
  storedCache = account;
}

export function clearAccount() {
  storedCache = null;
  try {
    fs.rmSync(ACCOUNT_FILE, { force: true });
  } catch {
    /* ignore */
  }
}

export function getStoredAccount(): AccountInfo | null {
  const stored = readStored();
  if (!stored) return null;
  return toAccountInfo(stored);
}

function toAccountInfo(stored: StoredAccount): AccountInfo {
  return {
    type: 'microsoft',
    name: stored.name,
    uuid: stored.uuid,
    avatarUrl: `https://mc-heads.net/avatar/${stored.uuid}/64`,
    expiresAt: stored.expiresAt,
  };
}

async function exchangeXbox(msaAccessToken: string): Promise<{ accessToken: string; name: string; uuid: string; xuid?: string }> {
  const authXbl = async (ticket: string) =>
    postJson<XboxResponse>(XBL_URL, {
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
      Properties: {
        AuthMethod: 'RPS',
        SiteName: 'user.auth.xboxlive.com',
        RpsTicket: ticket,
      },
    });

  // 不同的 MSA 令牌需要不同的 RpsTicket 前缀；先按 live 原始 token，失败后补 d=。
  let xbl: XboxResponse;
  try {
    xbl = await authXbl(msaAccessToken);
  } catch (err) {
    if (!(err instanceof AuthError)) throw err;
    xbl = await authXbl(`d=${msaAccessToken}`);
  }
  const xblToken = xbl.Token;
  if (!xblToken) throw new AuthError('Xbox Live 没有返回令牌', 502, 'XBL_TOKEN');

  const xsts = await postJson<XboxResponse>(XSTS_URL, {
    RelyingParty: 'rp://api.minecraftservices.com/',
    TokenType: 'JWT',
    Properties: {
      SandboxId: 'RETAIL',
      UserTokens: [xblToken],
    },
  });
  const xstsToken = xsts.Token;
  const uhs = xsts.DisplayClaims?.xui?.[0]?.uhs;
  const xuid = xsts.DisplayClaims?.xui?.[0]?.xid;
  if (!xstsToken || !uhs) throw new AuthError('Xbox 安全令牌无效，请确认账号已购买 Minecraft', 403, 'XSTS_TOKEN');

  const mc = await postJson<{ access_token?: string }>(MC_LOGIN_URL, {
    identityToken: `XBL3.0 x=${uhs};${xstsToken}`,
  });
  if (!mc.access_token) throw new AuthError('Minecraft 登录没有返回令牌', 502, 'MC_TOKEN');

  const profile = await getJson<{ id?: string; name?: string }>(MC_PROFILE_URL, mc.access_token);
  if (!profile.id || !profile.name) {
    throw new AuthError('这个账号还没有 Minecraft: Java 版档案，或尚未完成玩家名设置', 403, 'MC_NO_PROFILE');
  }
  const uuid = profile.id.replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/, '$1-$2-$3-$4-$5');
  return { accessToken: mc.access_token, name: profile.name, uuid, xuid };
}

/** 第一步：申请设备码，返回给前端展示。 */
export async function startMicrosoftLogin(): Promise<MicrosoftLoginChallenge> {
  prunePending();
  const res = await postForm(DEVICE_CODE_URL, {
    client_id: CLIENT_ID,
    scope: SCOPE,
    response_type: 'device_code',
  });
  const data = res as TokenResponse & {
    user_code?: string;
    device_code?: string;
    verification_uri?: string;
    expires_in?: number;
    interval?: number;
  };
  if (!data.device_code || !data.user_code || !data.verification_uri) {
    throw new AuthError('微软没有返回设备码，请稍后重试', 502, 'MSA_DEVICE_CODE');
  }
  const id = randomUUID();
  const session: PendingSession = {
    id,
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    interval: Math.max(3, Number(data.interval) || 5),
    expiresAt: Date.now() + Math.max(60, Number(data.expires_in) || 900) * 1000,
  };
  pending.set(id, session);
  return {
    id,
    userCode: session.userCode,
    verificationUri: session.verificationUri,
    expiresIn: Math.round((session.expiresAt - Date.now()) / 1000),
    interval: session.interval,
  };
}

/** 第二步：轮询设备码；前端按 interval 调用。 */
export async function pollMicrosoftLogin(id: string): Promise<MicrosoftLoginStatus> {
  const session = pending.get(id);
  if (!session) throw new AuthError('登录会话不存在或已过期，请重新获取验证码', 404, 'MSA_SESSION');
  if (session.expiresAt <= Date.now()) {
    pending.delete(id);
    throw new AuthError('验证码已过期，请重新获取', 410, 'MSA_EXPIRED');
  }

  let token: TokenResponse;
  try {
    token = await postForm(TOKEN_URL, {
      client_id: CLIENT_ID,
      device_code: session.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
  } catch (err) {
    const code = (err as AuthError).code;
    if (code === 'authorization_pending') return { status: 'pending' };
    if (code === 'slow_down') {
      session.interval += 5;
      return { status: 'pending' };
    }
    if (code === 'expired_token') {
      pending.delete(id);
      throw new AuthError('验证码已过期，请重新获取', 410, 'MSA_EXPIRED');
    }
    if (code === 'authorization_declined') {
      pending.delete(id);
      throw new AuthError('登录已被取消', 403, 'MSA_DECLINED');
    }
    throw err;
  }

  if (!token.access_token || !token.refresh_token) {
    throw new AuthError('微软没有返回完整令牌，请重试', 502, 'MSA_TOKEN');
  }
  pending.delete(id);

  const profile = await exchangeXbox(token.access_token);
  const now = Date.now();
  const stored: StoredAccount = {
    version: 1,
    name: profile.name,
    uuid: profile.uuid,
    accessToken: profile.accessToken,
    refreshToken: token.refresh_token,
    expiresAt: new Date(now + Math.max(60, Number(token.expires_in) || 3600) * 1000).toISOString(),
    obtainedAt: new Date(now).toISOString(),
    xuid: profile.xuid,
  };
  writeStored(stored);
  return { status: 'ok', account: toAccountInfo(stored) };
}

async function refreshStored(stored: StoredAccount): Promise<StoredAccount> {
  let token: TokenResponse;
  try {
    token = await postForm(TOKEN_URL, {
      client_id: CLIENT_ID,
      refresh_token: stored.refreshToken,
      grant_type: 'refresh_token',
      scope: SCOPE,
    });
  } catch (err) {
    if (err instanceof AuthError) {
      clearAccount();
      throw new AuthError('正版登录已过期，请在设置里重新登录', 401, 'MSA_REFRESH');
    }
    throw err;
  }
  if (!token.access_token || !token.refresh_token) {
    clearAccount();
    throw new AuthError('正版登录已过期，请在设置里重新登录', 401, 'MSA_REFRESH');
  }
  const profile = await exchangeXbox(token.access_token);
  const next: StoredAccount = {
    ...stored,
    name: profile.name,
    uuid: profile.uuid,
    accessToken: profile.accessToken,
    refreshToken: token.refresh_token,
    expiresAt: new Date(Date.now() + Math.max(60, Number(token.expires_in) || 3600) * 1000).toISOString(),
    xuid: profile.xuid ?? stored.xuid,
  };
  writeStored(next);
  return next;
}

async function ensureFresh(stored: StoredAccount): Promise<StoredAccount> {
  if (Date.parse(stored.expiresAt) - Date.now() > 120_000) return stored;
  if (!refreshLock) {
    refreshLock = refreshStored(stored).finally(() => {
      refreshLock = null;
    });
  }
  return refreshLock;
}

/**
 * 启动游戏时取用账号：有正版账号就刷新并用正版，否则回退离线。
 * 正版账号失效时抛错，而不是静默用离线身份进服务器。
 */
export async function getLaunchAuth(playerName: string): Promise<AuthSession> {
  const stored = readStored();
  if (!stored) {
    const offline = offlineAuth(playerName);
    return { ...offline, userType: 'legacy' };
  }
  const fresh = await ensureFresh(stored);
  return {
    name: fresh.name,
    uuid: fresh.uuid,
    accessToken: fresh.accessToken,
    userType: 'msa',
    clientId: CLIENT_ID,
    xuid: fresh.xuid ?? '',
  };
}
