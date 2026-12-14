/**
 * Version management API: remote catalog, loaders, local versions,
 * installation tasks, launching and deletion.
 */
import { Router, type Request, type Response } from 'express';
import type { InstallVersionRequest } from '../../shared/types.js';
import { getLoaderOptions, isLoaderType } from '../minecraft/loaders.js';
import { getRemoteVersions } from '../minecraft/mojang.js';
import { startInstall } from '../minecraft/installer.js';
import { LaunchError, launchGame } from '../minecraft/launcher.js';
import { startGameFileRepair } from '../minecraft/fileCheck.js';
import { createTask } from '../events.js';
import {
  deleteLocalVersion,
  getVersionDetail,
  scanLocalVersions,
} from '../minecraft/versionStore.js';

export const versionsRouter = Router();

function sendError(res: Response, err: unknown, status = 500) {
  const message = err instanceof Error ? err.message : String(err);
  res.status(status).json({ error: message });
}

/** GET /versions/remote → RemoteVersion[] */
versionsRouter.get('/versions/remote', async (_req: Request, res: Response) => {
  try {
    const versions = await getRemoteVersions();
    res.json(versions);
  } catch (err) {
    sendError(res, err, 502);
  }
});

/** GET /versions/loaders?mcVersion=1.20.1&type=fabric → LoaderOption[] */
versionsRouter.get('/versions/loaders', async (req: Request, res: Response) => {
  const mcVersion = String(req.query.mcVersion ?? '').trim();
  if (!mcVersion) {
    res.status(400).json({ error: '缺少 mcVersion 参数' });
    return;
  }
  const rawType = String(req.query.type ?? '').trim();
  if (rawType && !isLoaderType(rawType)) {
    res.status(400).json({ error: `不支持的加载器类型: ${rawType}` });
    return;
  }
  try {
    const options = await getLoaderOptions(mcVersion, rawType && isLoaderType(rawType) ? rawType : undefined);
    res.json(options);
  } catch (err) {
    sendError(res, err, 502);
  }
});

/** GET /versions/local → LocalVersion[] */
versionsRouter.get('/versions/local', async (_req: Request, res: Response) => {
  try {
    res.json(scanLocalVersions());
  } catch (err) {
    sendError(res, err);
  }
});

/** POST /versions/install → { taskId } */
versionsRouter.post('/versions/install', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as Partial<InstallVersionRequest>;
  if (!body || typeof body !== 'object') {
    res.status(400).json({ error: '请求体格式错误' });
    return;
  }
  try {
    const { taskId } = startInstall(body as InstallVersionRequest);
    res.json({ taskId });
  } catch (err) {
    sendError(res, err, 400);
  }
});

/** POST /versions/launch → LaunchedGame */
versionsRouter.post('/versions/launch', async (req: Request, res: Response) => {
  const body = (req.body ?? {}) as {
    versionId?: string;
    playerName?: string;
    accountId?: string;
    dryRun?: boolean;
  };
  try {
    const launched = await launchGame({
      versionId: String(body.versionId ?? ''),
      playerName: body.playerName,
      accountId: body.accountId,
      dryRun: Boolean(body.dryRun),
    });
    res.json(launched);
  } catch (err) {
    if (err instanceof LaunchError) {
      sendError(res, err, 400);
      return;
    }
    sendError(res, err);
  }
});

/**
 * POST /versions/launch-task → { taskId, task }
 * Starts a game launch as a task so the launch screen can follow real stages.
 */
versionsRouter.post('/versions/launch-task', (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { versionId?: string; playerName?: string; accountId?: string };
  const versionId = String(body.versionId ?? '').trim();
  if (!versionId) {
    res.status(400).json({ error: '缺少 versionId' });
    return;
  }

  const task = createTask('launch', `启动 ${versionId}`);
  task.update({ current: 0, total: 100, label: '正在准备启动…', stage: 'prepare' });
  task.log(`开始启动 ${versionId}`);

  let lastStage = '';
  void launchGame({
    versionId,
    playerName: body.playerName,
    accountId: body.accountId,
    onProgress: (progress) => {
      task.update({
        current: progress.percent,
        total: 100,
        label: progress.label,
        stage: progress.stage,
        detail: progress.detail,
      });
      if (progress.stage !== lastStage) {
        lastStage = progress.stage;
        task.log(progress.label + (progress.detail ? ` · ${progress.detail}` : ''));
      }
    },
  })
    .then((launched) => {
      task.update({ current: 100, total: 100, label: '游戏已启动', stage: 'done', detail: `pid ${launched.pid}` });
      task.log(`游戏已启动，pid=${launched.pid}`);
      task.done(launched);
    })
    .catch((err: unknown) => {
      task.fail(err);
    });

  res.json({
    taskId: task.id,
    task: { ...task.info, progress: { ...task.info.progress } },
  });
});

/**
 * POST /versions/:id/repair → { taskId }
 * Full file check: hash libraries/assets and refresh the asset index.
 */
versionsRouter.post('/versions/:id/repair', (req: Request, res: Response) => {
  const versionId = String(req.params.id ?? '');
  const full = req.body?.full !== false;
  try {
    res.json(startGameFileRepair(versionId, full));
  } catch (err) {
    sendError(res, err, 400);
  }
});

/** GET /versions/:id → LocalVersion + VersionDetail 字段 */
versionsRouter.get('/versions/:id', (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  try {
    const detail = getVersionDetail(id);
    if (!detail) {
      res.status(404).json({ error: `版本 ${id} 不存在` });
      return;
    }
    // 前端把它当 LocalVersion 用，这里同时带上详情字段，避免两边类型打架。
    const local = scanLocalVersions().find((item) => item.id === id);
    res.json({ ...detail, ...(local ?? {}) });
  } catch (err) {
    sendError(res, err, 400);
  }
});

/** DELETE /versions/:id → { ok: true } */
versionsRouter.delete('/versions/:id', (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  try {
    deleteLocalVersion(id);
    res.json({ ok: true });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes('不存在') ? 404 : 400;
    sendError(res, err, status);
  }
});
