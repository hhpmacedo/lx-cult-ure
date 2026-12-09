import type { Scraper } from '../types.js';
import { AgendaLxScraper } from './agenda-lx.js';
import { CartazCulturalScraper } from './cartaz-cultural.js';
import { TimeOutLisboaScraper } from './timeout-lisboa.js';
import { EventbriteLisboaScraper } from './eventbrite-lisboa.js';

/**
 * Registry of all available scrapers.
 * To add a new source: create a scraper class and add it here.
 */
export function getAllScrapers(): Scraper[] {
  return [
    new AgendaLxScraper(),
    new CartazCulturalScraper(),
    new TimeOutLisboaScraper(),
    new EventbriteLisboaScraper(),
  ];
}

/**
 * Get scrapers by ID. Useful for running specific scrapers.
 */
export function getScrapers(ids?: string[]): Scraper[] {
  const all = getAllScrapers();
  if (!ids || ids.length === 0) return all;
  return all.filter((s) => ids.includes(s.id));
}
