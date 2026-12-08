const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const [url, out, w = '1440', h = '900'] = process.argv.slice(2);
if (!url || !out) {
  console.error('usage: electron screenshot.cjs <url> <out.png> [width] [height]');
  process.exit(1);
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: Number(w),
    height: Number(h),
    show: false,
    frame: false,
    backgroundColor: '#f5f6fa',
    webPreferences: { offscreen: true, javascript: true },
  });
  win.webContents.setZoomFactor(1);

  try {
    await win.loadURL(url);
    await new Promise((r) => setTimeout(r, 2800));
    const img = await win.webContents.capturePage();
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, img.toPNG());
    console.log(`saved ${out} ${img.getSize().width}x${img.getSize().height}`);
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  } finally {
    app.quit();
  }
});
