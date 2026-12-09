import type { RawEvent } from '../types.js';

export interface EventDetails {
  startDate?: string; // YYYY-MM-DD
  endDate?: string;
  venue?: string;
  price?: string;
  imageUrl?: string;
  description?: string;
}

function toIsoDay(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = value.match(/^\d{4}-\d{2}-\d{2}/);
  return match ? match[0] : undefined;
}

type Json = Record<string, unknown>;

function first(value: unknown): unknown {
  return Array.isArray(value) ? value[0] : value;
}

function asObject(value: unknown): Json | undefined {
  const v = first(value);
  return v && typeof v === 'object' ? (v as Json) : undefined;
}

const EVENT_TYPES = /Event$|^(Festival|ExhibitionEvent|TheaterEvent|MusicEvent)$/;

function findEventNode(node: unknown): Record<string, unknown> | undefined {
  if (!node || typeof node !== 'object') return undefined;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findEventNode(item);
      if (found) return found;
    }
    return undefined;
  }
  const obj = node as Record<string, unknown>;
  const types = ([] as unknown[]).concat(obj['@type'] ?? []);
  if (types.some((t) => typeof t === 'string' && EVENT_TYPES.test(t))) return obj;
  if (obj['@graph']) return findEventNode(obj['@graph']);
  return undefined;
}

/**
 * Extract schema.org Event data (JSON-LD) from an event detail page.
 * Listing pages rarely carry dates, venue or price; detail pages usually
 * publish them here for search engines.
 */
export function parseEventJsonLd(html: string): EventDetails | null {
  const scripts = html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi
  );

  for (const [, body] of scripts) {
    let data: unknown;
    try {
      data = JSON.parse(body.trim());
    } catch {
      continue;
    }
    const event = findEventNode(data);
    if (!event) continue;

    const location = asObject(event.location);
    const offer = asObject(event.offers);
    const image = first(event.image);
    const imageObject = asObject(event.image);

    let price: string | undefined;
    const rawPrice = offer?.price ?? offer?.lowPrice;
    if (rawPrice !== undefined && rawPrice !== null && rawPrice !== '') {
      const amount = Number(rawPrice);
      if (!Number.isNaN(amount)) {
        price = amount === 0 ? 'Gratuito' : `${offer?.lowPrice !== undefined ? 'Desde ' : ''}${amount}€`;
      }
    } else if (event.isAccessibleForFree === true) {
      price = 'Gratuito';
    }

    return {
      startDate: toIsoDay(event.startDate),
      endDate: toIsoDay(event.endDate),
      venue: typeof location?.name === 'string' ? location.name : undefined,
      price,
      imageUrl:
        typeof image === 'string'
          ? image
          : typeof imageObject?.url === 'string'
            ? imageObject.url
            : undefined,
      description:
        typeof event.description === 'string' ? event.description.slice(0, 800) : undefined,
    };
  }
  return null;
}

async function fetchDetails(url: string, timeoutMs: number): Promise<EventDetails | null> {
  const res = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (compatible; LXCulture-Bot/1.0; newsletter curation)',
      Accept: 'text/html',
      'Accept-Language': 'pt-PT,pt;q=0.9',
    },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });
  if (!res.ok) return null;
  return parseEventJsonLd(await res.text());
}

/**
 * Fetch detail pages for a shortlist and return whatever structured data
 * they expose. Best effort: a failed page just yields no details.
 */
export async function enrichEvents(
  events: RawEvent[],
  { concurrency = 6, timeoutMs = 10000 } = {}
): Promise<Map<string, EventDetails>> {
  const results = new Map<string, EventDetails>();
  const queue = [...events];

  async function worker() {
    for (let event = queue.shift(); event; event = queue.shift()) {
      try {
        const details = await fetchDetails(event.url, timeoutMs);
        if (details) results.set(event.url, details);
      } catch {
        // Blocked, timed out or not HTML: carry on without details.
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(`[enrich] Structured details for ${results.size}/${events.length} shortlisted events`);
  return results;
}
