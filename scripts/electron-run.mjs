import { spawn } from 'node:child_process';
import electronPath from 'electron';

const env = { ...process.env };
// Some dev shells (and agent sandboxes) set ELECTRON_RUN_AS_NODE=1, which turns
// Electron into a plain Node process and makes `require('electron')` useless.
delete env.ELECTRON_RUN_AS_NODE;

if (process.argv.includes('--dev')) {
  env.VITE_DEV_URL = env.VITE_DEV_URL || 'http://127.0.0.1:5173';
}

const args = [];
// Some restricted Windows sessions (CI, remote agent desktops) cannot start the
// Chromium sandbox; opt out explicitly instead of failing with STATUS_BREAKPOINT.
if (env.HOSHINO_NO_SANDBOX === '1') args.push('--no-sandbox');
args.push('.');

const child = spawn(electronPath, args, { stdio: 'inherit', env });
child.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => child.kill(signal));
}
