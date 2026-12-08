/** Minimal smoke test for the Hoshino API. Usage: node scripts/smoke.mjs [baseUrl] */
const base = (process.argv[2] || process.env.HOSHINO_API || 'http://127.0.0.1:54321').replace(/\/$/, '');

const results = [];
async function check(name, path, validate = () => true) {
  const started = Date.now();
  try {
    const res = await fetch(`${base}${path}`);
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    const ok = res.ok && validate(body);
    results.push({ name, ok, status: res.status, ms: Date.now() - started, sample: summarize(body) });
    if (!ok) console.log(`✗ ${name} (${res.status}) ${summarize(body)}`);
    else console.log(`✓ ${name} ${Date.now() - started}ms`);
  } catch (err) {
    results.push({ name, ok: false, status: 0, ms: Date.now() - started, sample: String(err) });
    console.log(`✗ ${name} ${err}`);
  }
}

function summarize(value) {
  if (Array.isArray(value)) return `[${value.length}] ${JSON.stringify(value[0] ?? null)?.slice(0, 160) ?? ''}`;
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  return text.slice(0, 200);
}

await check('settings', '/api/settings', (b) => b && typeof b.memoryMB === 'number');
await check('system', '/api/system/info', (b) => b && b.platform);
await check('java', '/api/java', (b) => Array.isArray(b));
await check('versions.remote', '/api/versions/remote', (b) => Array.isArray(b) && b.length > 0);
await check('versions.loaders.fabric', '/api/versions/loaders?mcVersion=1.20.1&type=fabric', (b) => Array.isArray(b) && b[0]?.versions?.length > 0);
await check('versions.local', '/api/versions/local', (b) => Array.isArray(b));
await check('content.modrinth', '/api/content/search?source=modrinth&type=mod&query=sodium&limit=3', (b) => Array.isArray(b?.hits) && b.hits.length > 0);
await check('tasks', '/api/tasks', (b) => Array.isArray(b));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
