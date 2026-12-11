/**
 * Account routes: Microsoft device-code login and the current account.
 *
 * Tokens never leave the backend; the renderer only sees AccountInfo.
 */
import { Router } from 'express';
import {
  AuthError,
  clearAccount,
  createOfflineAccount,
  deleteAccount,
  getAccounts,
  getStoredAccount,
  pollMicrosoftLogin,
  startMicrosoftLogin,
  switchAccount,
} from '../minecraft/microsoftAuth.js';
import { AccountError } from '../minecraft/accounts.js';

export const authRouter = Router();

function fail(res: import('express').Response, err: unknown) {
  const known = err instanceof AuthError || err instanceof AccountError;
  const status = known ? (err as AuthError | AccountError).status : 500;
  const code = known ? (err as AuthError | AccountError).code : 'AUTH_ERROR';
  res.status(status).json({ error: err instanceof Error ? err.message : String(err), code });
}

/** GET /auth/account → { account: AccountInfo | null } */
authRouter.get('/auth/account', (_req, res) => {
  res.json({ account: getStoredAccount() });
});

/** GET /auth/accounts → AccountList */
authRouter.get('/auth/accounts', (_req, res) => {
  res.json(getAccounts());
});

/** POST /auth/accounts/offline { name } → AccountInfo */
authRouter.post('/auth/accounts/offline', (req, res) => {
  try {
    res.json({ account: createOfflineAccount(String(req.body?.name ?? '')) });
  } catch (err) {
    fail(res, err);
  }
});

/** POST /auth/accounts/:id/switch → AccountInfo */
authRouter.post('/auth/accounts/:id/switch', (req, res) => {
  try {
    res.json({ account: switchAccount(String(req.params.id ?? '')) });
  } catch (err) {
    fail(res, err);
  }
});

/** DELETE /auth/accounts/:id → { ok: true } */
authRouter.delete('/auth/accounts/:id', (req, res) => {
  try {
    deleteAccount(String(req.params.id ?? ''));
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

/** POST /auth/microsoft/start → MicrosoftLoginChallenge */
authRouter.post('/auth/microsoft/start', async (_req, res) => {
  try {
    res.json(await startMicrosoftLogin());
  } catch (err) {
    fail(res, err);
  }
});

/** POST /auth/microsoft/poll { id } → MicrosoftLoginStatus */
authRouter.post('/auth/microsoft/poll', async (req, res) => {
  try {
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    if (!id) {
      res.status(400).json({ error: '缺少登录会话 id', code: 'MISSING_SESSION' });
      return;
    }
    res.json(await pollMicrosoftLogin(id));
  } catch (err) {
    fail(res, err);
  }
});

/** POST /auth/logout → { ok: true } */
authRouter.post('/auth/logout', (_req, res) => {
  clearAccount();
  res.json({ ok: true });
});
