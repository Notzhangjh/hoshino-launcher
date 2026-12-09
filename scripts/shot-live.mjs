import puppeteer from 'puppeteer-core';

const [url, out, waitMs] = process.argv.slice(2);
const executablePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const wait = Number(waitMs || 1000);

const browser = await puppeteer.launch({
  executablePath,
  headless: true,
  args: ['--no-sandbox', '--hide-scrollbars', '--disable-gpu', '--force-device-scale-factor=1'],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForSelector('.intro', { timeout: 10000 });
  await page.evaluate(async () => {
    await Promise.all(
      Array.from(document.querySelectorAll('.intro img')).map((img) =>
        img.complete ? Promise.resolve() : new Promise((resolve) => { img.onload = img.onerror = resolve; })
      )
    );
  });
  await new Promise((r) => setTimeout(r, wait));
  await page.screenshot({ path: out });
  console.log(`saved ${out} after ${wait}ms`);
} finally {
  await browser.close();
}
