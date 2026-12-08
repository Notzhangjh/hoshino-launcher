import { Router } from 'express';
import { spawn } from 'node:child_process';
import { ensureDir } from '../config.js';
import {
  contentScriptDirectory,
  deleteContentFile,
  resolveContentFile,
  scanInstanceContent,
  toggleContentFile,
} from '../content/localContent.js';
import { instanceExists } from '../content/install.js';

/**
 * Local instance content routes. OWNED BY backend-content.
 *
 * GET    /instances/:id/content        -> InstanceContent
 * POST   /instances/:id/content/toggle -> { enabled, file }   (body: { file })
 * DELETE /instances/:id/content/file    -> { ok: true }        (query: file)
 * POST   /instances/:id/content/open    -> { ok: true }        (body: { sub })
 */
export const instancesRouter = Router();

function instanceId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function requireInstance(id: string) {
  if (!id) {
    const err = new Error('缺少实例 ID') as Error & { status?: number; code?: string };
    err.status = 400;
    err.code = 'MISSING_INSTANCE';
    throw err;
  }
  if (!instanceExists(id)) {
    const err = new Error(`实例 ${id} 不存在`) as Error & { status?: number; code?: string };
    err.status = 404;
    err.code = 'INSTANCE_NOT_FOUND';
    throw err;
  }
}

function fail(res: any, e: unknown) {
  const message = e instanceof Error ? e.message : String(e);
  const status = (e as { status?: number })?.status ?? (/不存在|缺少/.test(message) ? 404 : 500);
  const code = (e as { code?: string })?.code ?? (status === 404 ? 'NOT_FOUND' : 'CONTENT_ERROR');
  res.status(status).json({ error: message, code });
}

instancesRouter.get('/instances/:id/content', async (req, res) => {
  try {
    const id = instanceId(req.params.id);
    requireInstance(id);
    res.json(await scanInstanceContent(id));
  } catch (e) {
    fail(res, e);
  }
});

instancesRouter.post('/instances/:id/content/toggle', async (req, res) => {
  try {
    const id = instanceId(req.params.id);
    requireInstance(id);
    const file = typeof req.body?.file === 'string' ? req.body.file : '';
    if (!file) {
      const err = new Error('缺少文件名') as Error & { status?: number; code?: string };
      err.status = 400;
      err.code = 'MISSING_FILE';
      throw err;
    }
    const result = await toggleContentFile(id, file);
    res.json(result);
  } catch (e) {
    fail(res, e);
  }
});

instancesRouter.delete('/instances/:id/content/file', async (req, res) => {
  try {
    const id = instanceId(req.params.id);
    requireInstance(id);
    const file = typeof req.query.file === 'string' ? req.query.file : '';
    if (!file) {
      const err = new Error('缺少文件名') as Error & { status?: number; code?: string };
      err.status = 400;
      err.code = 'MISSING_FILE';
      throw err;
    }
    await resolveContentFile(id, file);
    await deleteContentFile(id, file);
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});

instancesRouter.post('/instances/:id/content/open', (req, res) => {
  try {
    const id = instanceId(req.params.id);
    requireInstance(id);
    const sub = typeof req.body?.sub === 'string' && req.body.sub ? req.body.sub : 'mods';
    if (!['mods', 'resourcepacks', 'shaderpacks', 'datapacks'].includes(sub)) {
      const err = new Error(`不允许打开目录：${sub}`) as Error & { status?: number; code?: string };
      err.status = 400;
      err.code = 'INVALID_SUB';
      throw err;
    }
    const dir = contentScriptDirectory(id, sub);
    ensureDir(dir);
    spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});
