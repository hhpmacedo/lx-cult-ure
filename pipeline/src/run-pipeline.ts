import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from 'fs';
import { join, resolve } from 'path';
import { getScrapers } from './scrapers/index.js';
import { curateEvents } from './ai/curator.js';
import { startReviewServer } from './review/server.js';
import { publishEdition } from './publish.js';
import { getAllReviewScrapers } from './reviews/index.js';
import { recordScraperRun } from './monitoring/health.js';
import { assessEdition } from './curation/quality.js';
import { loadEnv } from './lib/env.js';
import { getEditionWindow } from './lib/week.js';
import type { RawEvent, CriticReview, PipelineConfig } from './types.js';

loadEnv();

/** Fewer sources or events than this means scraping is broken, not that Lisbon is quiet. */
const MIN_SOURCES_WITH_EVENTS = 2;
const MIN_RAW_EVENTS = 40;

function getWeekConfig(): PipelineConfig {
  const pipelineDir = resolve('.');
  const projectRoot = resolve('..'); // Assumes pipeline/ is inside lx-cult-ure/

  return {
    cacheDir: join(pipelineDir, '.cache'),
    contentDir: join(projectRoot, 'src', 'content'),
    ...getEditionWindow(),
  };
}

/** Append to the GitHub Actions job summary when running in CI. */
function summarize(markdown: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) appendFileSync(file, markdown + '\n');
}

// --- Pipeline Steps ---

async function stepScrape(config: PipelineConfig): Promise<RawEvent[]> {
  console.log('\n═══════════════════════════════════════');
  console.log('  PASSO 1: SCRAPING');
  console.log(`  Semana: ${config.weekId}`);
  console.log('═══════════════════════════════════════\n');

  const scrapers = getScrapers();
  const allEvents: RawEvent[] = [];

  // Run scrapers sequentially (each opens its own browser)
  const counts: Array<{ id: string; count: number }> = [];
  for (const scraper of scrapers) {
    const started = Date.now();
    let events: RawEvent[] = [];
    let error: string | undefined;
    try {
      events = await scraper.scrape();
    } catch (err) {
      error = String(err);
      console.error(`[${scraper.id}] Error:`, err);
    }
    allEvents.push(...events);
    counts.push({ id: scraper.id, count: events.length });
    recordScraperRun({
      sourceId: scraper.id,
      timestamp: new Date().toISOString(),
      success: events.length > 0,
      eventCount: events.length,
      durationMs: Date.now() - started,
      error,
    });
  }

  console.log(`\n✓ Total: ${allEvents.length} eventos de ${scrapers.length} fontes`);
  summarize(
    `### Scraping\n\n| Fonte | Eventos |\n|---|---|\n` +
      counts.map((c) => `| ${c.id} | ${c.count}${c.count === 0 ? ' ⚠️' : ''} |`).join('\n')
  );

  const working = counts.filter((c) => c.count > 0).length;
  if (working < MIN_SOURCES_WITH_EVENTS || allEvents.length < MIN_RAW_EVENTS) {
    throw new Error(
      `Scraping degraded: ${allEvents.length} events from ${working}/${scrapers.length} sources ` +
        `(need ${MIN_RAW_EVENTS} events from ${MIN_SOURCES_WITH_EVENTS} sources)`
    );
  }

  // Save to cache
  mkdirSync(config.cacheDir, { recursive: true });
  const cachePath = join(config.cacheDir, 'raw-events.json');
  writeFileSync(cachePath, JSON.stringify(allEvents, null, 2));
  console.log(`  Guardado em: ${cachePath}`);

  return allEvents;
}

/**
 * Scrape critic reviews. Best effort: quotes are a bonus, so a failure here
 * never blocks the edition.
 */
async function stepReviews(config: PipelineConfig): Promise<CriticReview[]> {
  console.log('\n═══════════════════════════════════════');
  console.log('  PASSO 1b: CRÍTICAS');
  console.log('═══════════════════════════════════════\n');

  const reviews: CriticReview[] = [];
  for (const scraper of getAllReviewScrapers()) {
    try {
      reviews.push(...(await scraper.scrapeReviews()));
    } catch (error) {
      console.error(`[${scraper.id}] Error:`, error);
    }
  }

  mkdirSync(config.cacheDir, { recursive: true });
  writeFileSync(join(config.cacheDir, 'reviews.json'), JSON.stringify(reviews, null, 2));
  console.log(`\n✓ ${reviews.length} críticas recolhidas`);
  return reviews;
}

async function stepCurate(config: PipelineConfig) {
  console.log('\n═══════════════════════════════════════');
  console.log('  PASSO 2: CURADORIA AI');
  console.log('═══════════════════════════════════════\n');

  // Load raw events
  const rawPath = join(config.cacheDir, 'raw-events.json');
  if (!existsSync(rawPath)) {
    console.error('Ficheiro de eventos em bruto não encontrado. Execute o passo de scraping primeiro.');
    console.error(`  Esperado: ${rawPath}`);
    process.exit(1);
  }

  const rawEvents: RawEvent[] = JSON.parse(
    readFileSync(rawPath, 'utf-8')
  );
  console.log(`Eventos em bruto: ${rawEvents.length}`);

  const reviewsPath = join(config.cacheDir, 'reviews.json');
  const reviews: CriticReview[] =
    process.argv.includes('--reviews') && existsSync(reviewsPath)
    ? JSON.parse(readFileSync(reviewsPath, 'utf-8'))
    : [];

  const result = await curateEvents(rawEvents, config.weekStart, config.weekEnd, {
    weekId: config.weekId,
    editionsDir: join(config.contentDir, 'editions'),
    reviews,
  });

  // Save curated events
  const curatedPath = join(config.cacheDir, 'curated-events.json');
  writeFileSync(curatedPath, JSON.stringify(result, null, 2));
  console.log(`\n✓ ${result.events.length} eventos curados`);
  console.log(`  Guardado em: ${curatedPath}`);
}

async function stepReview(config: PipelineConfig) {
  console.log('\n═══════════════════════════════════════');
  console.log('  PASSO 3: REVISÃO HUMANA');
  console.log('═══════════════════════════════════════\n');

  await startReviewServer(config.cacheDir, async (data) => {
    publishEdition(data, config);
  });
}

async function stepPublish(config: PipelineConfig) {
  console.log('\n═══════════════════════════════════════');
  console.log('  PASSO 4: PUBLICAÇÃO');
  console.log('═══════════════════════════════════════\n');

  const approvedPath = join(config.cacheDir, 'approved-events.json');
  const curatedPath = join(config.cacheDir, 'curated-events.json');

  const sourcePath = existsSync(approvedPath)
    ? approvedPath
    : curatedPath;

  if (!existsSync(sourcePath)) {
    console.error('Nenhum ficheiro de eventos encontrado para publicar.');
    process.exit(1);
  }

  const data = JSON.parse(readFileSync(sourcePath, 'utf-8'));
  publishEdition(data, config);
}

async function stepAutoPublish(config: PipelineConfig) {
  console.log('\n═══════════════════════════════════════');
  console.log('  PASSO 3: AUTO-PUBLICAÇÃO');
  console.log('═══════════════════════════════════════\n');

  const curatedPath = join(config.cacheDir, 'curated-events.json');

  if (!existsSync(curatedPath)) {
    console.error('Nenhum ficheiro de eventos curados encontrado.');
    process.exit(1);
  }

  // Selection (score floor, category and carry-over caps) already happened
  // in curation. Here we only decide whether the result is fit to send.
  const data = JSON.parse(readFileSync(curatedPath, 'utf-8'));
  const report = assessEdition(data);

  console.log(`  Eventos: ${report.stats.total} (${report.stats.newEvents} estreias)`);
  console.log(`  Categorias: ${JSON.stringify(report.stats.categories)}`);
  summarize(
    `### Edição ${config.weekId}\n\n- Eventos: ${report.stats.total} (${report.stats.newEvents} estreias)\n` +
      `- Categorias: ${JSON.stringify(report.stats.categories)}\n` +
      (report.ok ? '' : `\n**Bloqueada:**\n${report.problems.map((p) => `- ${p}`).join('\n')}`)
  );

  if (!report.ok) {
    throw new Error(
      `Edition failed the quality gate and was not published:\n  - ${report.problems.join('\n  - ')}`
    );
  }

  publishEdition(data, config);
}

// --- Main ---

async function main() {
  const step = process.argv[2]; // scrape | curate | review | publish
  const config = getWeekConfig();

  console.log(`\n🎭 LX Cult(ure) — Pipeline de Curadoria`);
  console.log(`   Semana: ${config.weekId} (${config.weekStart} → ${config.weekEnd})`);

  switch (step) {
    case 'scrape':
      await stepScrape(config);
      break;

    case 'reviews':
      await stepReviews(config);
      break;

    case 'curate':
      await stepCurate(config);
      break;

    case 'review':
      await stepReview(config);
      break;

    case 'publish':
      await stepPublish(config);
      break;

    default: {
      // Full pipeline
      const autoMode = process.argv.includes('--auto');
      console.log(`\nA executar pipeline ${autoMode ? 'automático' : 'completo'}...\n`);
      await stepScrape(config);
      // Opt-in: the review scrapers currently return mostly non-review
      // articles, which would be worse than no quotes at all.
      if (process.argv.includes('--reviews')) {
        await stepReviews(config);
      }
      await stepCurate(config);
      if (autoMode) {
        await stepAutoPublish(config);
      } else {
        await stepReview(config);
      }
      break;
    }
  }
}

main().catch((error) => {
  console.error('Pipeline error:', error);
  process.exit(1);
});
