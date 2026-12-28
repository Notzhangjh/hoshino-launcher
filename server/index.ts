import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { onEvent } from './events.js';
import { systemRouter } from './routes/system.js';
import { versionsRouter } from './routes/versions.js';
import { contentRouter } from './routes/content.js';
import { instancesRouter } from './routes/instances.js';
import { authRouter } from './routes/auth.js';
import { homeRouter } from './routes/home.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

export interface ServerHandle {
  port: number;
  close: () => Promise<void>;
}

export async function startServer(preferredPort = Number(process.env.HOSHINO_PORT || 54321)): Promise<ServerHandle> {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '4mb' }));

  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });

  // Server-sent events: task progress + log lines.
  app.get('/api/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: hello\ndata: {"ok":true}\n\n`);
    const off = onEvent((event) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    });
    const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(heartbeat);
      off();
    });
  });

  app.use('/api', systemRouter);
  app.use('/api', versionsRouter);
  app.use('/api', contentRouter);
  app.use('/api', instancesRouter);
  app.use('/api', authRouter);
  app.use('/api', homeRouter);

  app.get('/api/health', (_req, res) => res.json({ ok: true, at: Date.now() }));

  const distDir = path.join(projectRoot, 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false, maxAge: '1h' }));
  }
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    const indexFile = path.join(distDir, 'index.html');
    if (fs.existsSync(indexFile)) return res.sendFile(indexFile);
    res.status(404).send('Hoshino Launcher dev server. Open the Vite dev server (5173) in a browser.');
  });

  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[api]', err);
    res.status(500).json({ error: err.message || '服务器错误' });
  });

  const server = await listenWithFallback(app, preferredPort);
  const actualPort = (server.address() as { port: number }).port;
  return {
    port: actualPort,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function listenWithFallback(app: express.Express, startPort: number) {
  return new Promise<import('node:http').Server>((resolve, reject) => {
    let port = startPort;
    let attempts = 0;
    const tryListen = () => {
      const server = app.listen(port, '127.0.0.1');
      server.once('listening', () => resolve(server));
      server.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && attempts < 20) {
          attempts++;
          port++;
          tryListen();
        } else {
          reject(err);
        }
      });
    };
    tryListen();
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startServer()
    .then(({ port }) => console.log(`[hoshino] api server ready on http://127.0.0.1:${port}`))
    .catch((err) => {
      console.error('[hoshino] failed to start api server', err);
      process.exit(1);
    });
}
