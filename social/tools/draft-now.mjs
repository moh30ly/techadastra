// Writes posts for every empty slot in the next 7 days right now, instead of waiting for the daily run.
// On the server: docker compose exec social node /social/tools/draft-now.mjs
const d = await import('/app/src/drafter.mjs');
const { cfg, loadSettings } = await import('/app/src/config.mjs');
const db = await import('/app/src/db.mjs');
const { utcToZoned } = await import('/app/src/time.mjs');
try {
  if (!cfg.anthropicKey) throw new Error('ANTHROPIC_API_KEY is not set in the container');
  await db.connect(cfg.databaseUrl);
  const settings = loadSettings();
  const today = utcToZoned(new Date(), settings.timezone).day;
  console.log(`Writing posts from ${today} for ${settings.drafting?.daysAhead || 7} days. This takes a minute or two...`);
  console.log(`Added ${await d.draftDays(today, settings.drafting?.daysAhead || 7)} posts.`);
  process.exit(0);
} catch (e) {
  console.log('FAILED:', e.message);
  process.exit(1);
}
