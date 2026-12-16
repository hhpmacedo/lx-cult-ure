import type { RawEvent, Scraper } from '../types.js';
import { addDays, toIsoDate } from '../lib/week.js';

/** Shape of one item from the Agenda LX events endpoint (fields we use). */
interface AgendaLxEvent {
  id: number;
  title?: { rendered?: string };
  subtitle?: string;
  subject?: string;
  string_dates?: string;
  string_times?: string;
  description?: string[] | string;
  venue?: Record<string, { name?: string }> | false;
  categories_name_list?: Record<string, { name?: string }> | false;
  featured_media_large?: string;
  link?: string;
  occurences?: string[];
  StartDate?: string; // next occurrence from today
  LastDate?: string;
  price_cat?: 'free' | 'value' | 'unknown' | string;
  price_val?: string;
}

const PAGE_SIZE = 50; // the API caps per_page at 50
const MAX_PAGES = 30;
/** Occurrences closer together than this belong to the same run. */
const RUN_GAP_DAYS = 30;

function decodeEntities(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function names(list: AgendaLxEvent['venue']): string[] {
  if (!list || typeof list !== 'object') return [];
  return Object.values(list)
    .map((item) => item?.name?.trim())
    .filter((name): name is string => !!name);
}

/** Prices arrive as a PHP-serialized array; pull the amounts out of it. */
export function parseAgendaLxPrice(category?: string, serialized?: string): string | undefined {
  if (category === 'free') return 'Gratuito';
  if (category !== 'value' || !serialized) return undefined;

  // Each entry may itself be a range ("22-24") or carry a currency sign.
  const amounts = [...serialized.matchAll(/"value";s:\d+:"([^"]*)"/g)]
    .flatMap(([, value]) => value.match(/\d+(?:[.,]\d+)?/g) || [])
    .map((n) => Number(n.replace(',', '.')))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (amounts.length === 0) return undefined;

  const format = (n: number) => `${String(n).replace('.', ',')}€`;
  const min = Math.min(...amounts);
  const max = Math.max(...amounts);
  return min === max ? format(min) : `${format(min)}–${format(max)}`;
}

/**
 * First day of the run the event is currently in. Recurring events keep
 * occurrences from past years in the same record, so walk back from the
 * next occurrence only while the dates stay close together.
 */
export function currentRunStart(occurrences: string[], next: string): string {
  const past = occurrences.filter((d) => d <= next).sort().reverse();
  let start = next;
  for (const day of past) {
    if (day < addDays(start, -RUN_GAP_DAYS)) break;
    start = day;
  }
  return start;
}

export function toRawEvent(event: AgendaLxEvent, scrapedAt: string): RawEvent | null {
  const title = decodeEntities(event.title?.rendered || '');
  if (!title || !event.link) return null;

  const description = Array.isArray(event.description)
    ? event.description.join(' ')
    : event.description || '';
  const subtitle = decodeEntities(event.subtitle || '');
  const next = event.StartDate;

  return {
    title,
    rawDescription: [subtitle, decodeEntities(description)].filter(Boolean).join('. '),
    venue: names(event.venue).join(' / ') || undefined,
    dateText: event.string_dates || undefined,
    startDate: next ? currentRunStart(event.occurences || [], next) : undefined,
    endDate: event.LastDate || undefined,
    timeText: event.string_times || undefined,
    priceText: parseAgendaLxPrice(event.price_cat, event.price_val),
    category: names(event.categories_name_list).join(', ') || event.subject || undefined,
    imageUrl: event.featured_media_large || undefined,
    url: event.link,
    source: 'agenda-lx',
    scrapedAt,
  };
}

/**
 * Agenda Cultural de Lisboa (agendalx.pt), the city council's cultural agenda.
 *
 * Unlike the other sources this is a JSON API, not a scraped page: it returns
 * structured dates, venue, price and image, sorted by next occurrence.
 */
export class AgendaLxScraper implements Scraper {
  id = 'agenda-lx';
  name = 'Agenda Cultural de Lisboa';
  baseUrl = 'https://www.agendalx.pt';

  /** Fetch every event with an occurrence in the next `days` days. */
  async scrape(days = 7): Promise<RawEvent[]> {
    const until = addDays(toIsoDate(new Date()), days - 1);
    const scrapedAt = new Date().toISOString();
    const events: RawEvent[] = [];

    try {
      console.log(`[${this.id}] Fetching events up to ${until}...`);
      for (let page = 1; page <= MAX_PAGES; page++) {
        const res = await fetch(
          `${this.baseUrl}/wp-json/agendalx/v1/events?per_page=${PAGE_SIZE}&page=${page}`,
          {
            headers: {
              'User-Agent': 'Mozilla/5.0 (compatible; LXCulture-Bot/1.0; newsletter curation)',
              Accept: 'application/json',
            },
            signal: AbortSignal.timeout(60000),
          }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status} on page ${page}`);

        const items = (await res.json()) as AgendaLxEvent[];
        if (!Array.isArray(items) || items.length === 0) break;

        for (const item of items) {
          if (item.StartDate && item.StartDate > until) continue;
          const event = toRawEvent(item, scrapedAt);
          if (event) events.push(event);
        }

        const last = items[items.length - 1]?.StartDate;
        if (items.length < PAGE_SIZE || (last && last > until)) break;
      }
      console.log(`[${this.id}] Found ${events.length} events`);
    } catch (error) {
      // Keep whatever pages succeeded; the pipeline decides if it is enough.
      console.error(`[${this.id}] Fetch failed after ${events.length} events:`, error);
    }
    return events;
  }
}
