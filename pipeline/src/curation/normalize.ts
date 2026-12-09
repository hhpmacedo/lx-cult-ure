import { createHash } from 'crypto';
import type { RawEvent } from '../types.js';

/** Lowercase, strip accents and punctuation. Used for matching, never for display. */
export function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Strip query string, fragment and trailing slash so the same page always compares equal. */
export function canonicalUrl(url: string): string {
  return url.split('#')[0].split('?')[0].replace(/\/+$/, '').toLowerCase();
}

/**
 * Stable event id derived from the event's source URL. The same event keeps
 * the same id across editions, which is what lets reader feedback and the
 * "already featured" memory work. (Titles are rewritten by the editor model
 * every week, so they are not a stable key.)
 */
export function stableEventId(url: string): string {
  const hash = createHash('sha1').update(canonicalUrl(url)).digest('hex');
  return `e-${hash.slice(0, 10)}`;
}

const JUNK_TITLE = /^(menu|pesquisar|newsletter|subscrever|ver mais|ler mais|publicidade|cookies?)\b/i;

function isHttpUrl(url: string | undefined): boolean {
  return !!url && /^https?:\/\//i.test(url);
}

function richness(e: RawEvent): number {
  return (
    (e.rawDescription?.length || 0) +
    (e.dateText ? 100 : 0) +
    (e.venue ? 100 : 0) +
    (e.priceText ? 50 : 0) +
    (e.imageUrl ? 50 : 0)
  );
}

/**
 * Drop junk and merge duplicates (same URL, or same normalized title)
 * before spending any tokens. The richest record wins and inherits
 * fields the others had.
 */
export function dedupeRawEvents(events: RawEvent[]): RawEvent[] {
  const byKey = new Map<string, RawEvent>();
  const urlToKey = new Map<string, string>();

  for (const event of events) {
    const title = event.title?.trim();
    if (!title || title.length < 4 || JUNK_TITLE.test(title)) continue;
    if (!isHttpUrl(event.url)) continue;

    const titleKey = normalizeText(title);
    if (!titleKey) continue;
    const url = canonicalUrl(event.url);
    const key = urlToKey.get(url) ?? titleKey;
    urlToKey.set(url, key);

    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...event, title });
      continue;
    }
    const [best, other] =
      richness(event) > richness(existing) ? [event, existing] : [existing, event];
    byKey.set(key, {
      ...best,
      title: best.title.trim(),
      venue: best.venue || other.venue,
      neighborhood: best.neighborhood || other.neighborhood,
      dateText: best.dateText || other.dateText,
      timeText: best.timeText || other.timeText,
      priceText: best.priceText || other.priceText,
      imageUrl: best.imageUrl || other.imageUrl,
    });
  }

  return Array.from(byKey.values());
}
