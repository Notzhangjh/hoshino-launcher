/**
 * Account routes: Microsoft device-code login and the current account.
 *
 * Tokens never leave the backend; the renderer only sees AccountInfo.
 */
import { Router } from 'express';
import {
  AuthError,
  clearAccount,
  getStoredAccount,
  pollMicrosoftLogin,
  startMicrosoftLogin,
} from '../minecraft/microsoftAuth.js';

export const authRouter = Router();

function fail(res: import('express').Response, err: unknown) {
  const status = err instanceof AuthError ? err.status : 500;
  const code = err instanceof AuthError ? err.code : 'AUTH_ERROR';
  res.status(status).json({ error: err instanceof Error ? err.message : String(err), code });
}

/** GET /auth/account → { account: AccountInfo | null } */
authRouter.get('/auth/account', (_req, res) => {
  res.json({ account: getStoredAccount() });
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
