import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { canonicalUrl } from './normalize.js';

export interface EditionHistory {
  /** canonical URL -> number of recent editions the event appeared in */
  appearances: Map<string, number>;
  /** canonical URLs in the most recent edition */
  previousUrls: Set<string>;
}

/**
 * Read the last few published editions so the editor knows what readers
 * have already been shown. `excludeSlug` skips the edition being (re)built.
 */
export function loadEditionHistory(
  editionsDir: string,
  excludeSlug: string,
  lookback = 4
): EditionHistory {
  const appearances = new Map<string, number>();
  const previousUrls = new Set<string>();
  if (!existsSync(editionsDir)) return { appearances, previousUrls };

  const files = readdirSync(editionsDir)
    .filter((f) => f.endsWith('.json') && f.replace('.json', '') < excludeSlug)
    .sort()
    .reverse()
    .slice(0, lookback);

  files.forEach((file, index) => {
    try {
      const edition = JSON.parse(readFileSync(join(editionsDir, file), 'utf-8'));
      for (const event of edition.events || []) {
        if (!event.originalUrl) continue;
        const url = canonicalUrl(event.originalUrl);
        appearances.set(url, (appearances.get(url) || 0) + 1);
        if (index === 0) previousUrls.add(url);
      }
    } catch {
      // A corrupt past edition must not block this week's.
    }
  });

  return { appearances, previousUrls };
}
