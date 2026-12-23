// Writes posts for every empty slot in the next 7 days right now, instead of waiting for the daily run.
// On the server: docker compose exec social node /social/tools/draft-now.mjs
const step = (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`);
step('Starting.');
setTimeout(() => { step('FAILED: gave up after 10 minutes with no answer.'); process.exit(1); }, 10 * 60000).unref();
try {
  const { cfg, loadSettings } = await import('/app/src/config.mjs');
  if (!cfg.anthropicKey) throw new Error('ANTHROPIC_API_KEY is not set in the container (after editing .env run: docker compose up -d social)');
  step('Checking the connection to Claude (api.anthropic.com)...');
  const r = await fetch('https://api.anthropic.com/v1/models?limit=1', { headers: { 'x-api-key': cfg.anthropicKey, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(20000) })
    .catch((e) => { throw new Error(`the server cannot reach api.anthropic.com: ${e.cause?.code || e.message}`); });
  if (r.status === 401) throw new Error('Anthropic says the API key is invalid (401). Check ANTHROPIC_API_KEY in .env.');
  if (!r.ok) throw new Error(`Anthropic answered HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  step('Claude is reachable and the key works.');
  const db = await import('/app/src/db.mjs');
  const { utcToZoned } = await import('/app/src/time.mjs');
  const d = await import('/app/src/drafter.mjs');
  step('Connecting to the database...');
  await db.connect(cfg.databaseUrl);
  const settings = loadSettings();
  const days = settings.drafting?.daysAhead || 7;
  const today = utcToZoned(new Date(), settings.timezone).day;
  step(`Writing posts from ${today} for ${days} days. This takes a minute or two...`);
  step(`Done. Added ${await d.draftDays(today, days)} posts.`);
  process.exit(0);
} catch (e) {
  step(`FAILED: ${e.message}`);
  process.exit(1);
}
