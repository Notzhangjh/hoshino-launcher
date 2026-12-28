import { Router, raw } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DATA_DIR, getSettings } from '../config.js';

export const homeRouter = Router();

const HOME_IMAGE_DIR = path.join(DATA_DIR, 'home');
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

interface ImageKind {
  ext: 'png' | 'jpg' | 'webp' | 'gif';
  mime: string;
}

/** Identify raster image formats by their magic bytes, never by the client-provided name. */
function detectImage(buffer: Buffer): ImageKind | null {
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (buffer.length >= 6) {
    const header = buffer.subarray(0, 6).toString('ascii');
    if (header === 'GIF87a' || header === 'GIF89a') return { ext: 'gif', mime: 'image/gif' };
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

homeRouter.get('/home/background', (_req, res) => {
  const name = getSettings().homeBackground;
  if (!name) return res.status(404).json({ error: '还没有设置首页背景' });
  const file = path.join(HOME_IMAGE_DIR, path.basename(name));
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return res.status(404).json({ error: '首页背景文件不存在' });
  }
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.sendFile(file);
});

homeRouter.post(
  '/home/background',
  raw({ type: ['application/octet-stream', 'image/*'], limit: '12mb' }),
  (req, res) => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return res.status(400).json({ error: '没有收到图片文件' });
    }
    if (body.length > MAX_IMAGE_BYTES) {
      return res.status(400).json({ error: '图片不能超过 10 MB' });
    }
    const image = detectImage(body);
    if (!image) {
      return res.status(400).json({ error: '只支持 JPG、PNG、WebP 或 GIF 图片' });
    }
    fs.mkdirSync(HOME_IMAGE_DIR, { recursive: true });
    const fileName = `home-${randomUUID()}.${image.ext}`;
    fs.writeFileSync(path.join(HOME_IMAGE_DIR, fileName), body);
    return res.json({ fileName });
  }
);
