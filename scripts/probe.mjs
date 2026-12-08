import puppeteer from 'puppeteer-core';

const [url, x = '10', y = '10'] = process.argv.slice(2);
const executablePath = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const browser = await puppeteer.launch({ executablePath, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise((r) => setTimeout(r, 2000));
  const info = await page.evaluate(({ x, y }) => {
    const el = document.elementFromPoint(x, y);
    const cs = (node) => {
      const s = getComputedStyle(node);
      return { bg: s.backgroundColor, img: s.backgroundImage.slice(0, 120), color: s.color, cls: node.className, tag: node.tagName };
    };
    return {
      theme: document.documentElement.dataset.theme,
      body: cs(document.body),
      html: cs(document.documentElement),
      root: document.getElementById('root') ? cs(document.getElementById('root')) : null,
      at: el ? cs(el) : null,
      chain: el ? (() => { const out = []; let n = el; while (n && out.length < 5) { out.push(cs(n)); n = n.parentElement; } return out; })() : [],
    };
  }, { x: Number(x), y: Number(y) });
  console.log(JSON.stringify(info, null, 2));
} finally {
  await browser.close();
}
