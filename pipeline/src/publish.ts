import { writeFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import type { CuratedEvent, Edition, PipelineConfig } from './types.js';
import { isoWeek } from './lib/week.js';

interface PublishInput {
  introText: string;
  events: CuratedEvent[];
}

/**
 * Writes the approved edition to the Astro content collection.
 * Creates a JSON file in src/content/editions/{weekId}.json
 */
export function publishEdition(
  input: PublishInput,
  config: PipelineConfig
): string {
  const { year, week } = isoWeek(config.weekStart);
  const edition: Edition = {
    slug: config.weekId,
    weekNumber: week,
    year,
    dateRange: {
      start: config.weekStart,
      end: config.weekEnd,
    },
    introText: input.introText,
    publishedAt: new Date().toISOString(),
    events: input.events.map((e, i) => ({
      ...e,
      id: e.id || `evt-${String(i + 1).padStart(3, '0')}`,
      time: coerceString(e.time),
      price: coerceString(e.price),
      criticSource: coerceString(e.criticSource),
      criticQuote: coerceString(e.criticQuote),
    })),
  };

  // Ensure the editions directory exists
  const editionsDir = join(config.contentDir, 'editions');
  if (!existsSync(editionsDir)) {
    mkdirSync(editionsDir, { recursive: true });
  }

  const filePath = join(editionsDir, `${config.weekId}.json`);
  writeFileSync(filePath, JSON.stringify(edition, null, 2), 'utf-8');

  console.log(`\n✓ Edição publicada: ${filePath}`);
  console.log(`  ${edition.events.length} eventos`);
  console.log(
    `  ${edition.events.filter((e) => e.featured).length} destaques`
  );

  return filePath;
}

function coerceString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.start === 'string' && typeof obj.end === 'string') {
      return `${obj.start}–${obj.end}`;
    }
    for (const key of ['value', 'text', 'label', 'quote', 'source', 'name']) {
      if (typeof obj[key] === 'string') return obj[key] as string;
    }
  }
  return undefined;
}
