import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import { join, resolve } from 'path';
import type { RawEvent, CuratedEvent, Category, CriticReview } from '../types.js';
import {
  CURATOR_SYSTEM_PROMPT,
  buildTriagePrompt,
  buildEditorPrompt,
} from './prompts.js';
import { OPUS_MODEL, SONNET_MODEL } from './models.js';
import { buildFeedbackContext } from '../feedback/aggregate.js';
import { canonicalUrl, dedupeRawEvents, stableEventId } from '../curation/normalize.js';
import { CATEGORIES, selectEdition } from '../curation/select.js';
import { enrichEvents, type EventDetails } from '../curation/enrich.js';
import { loadEditionHistory, type EditionHistory } from '../curation/history.js';

export interface CurationResult {
  introText: string;
  events: CuratedEvent[];
}

export interface CurationOptions {
  /** Slug of the edition being built, used to look up what was already published. */
  weekId?: string;
  /** Directory of published editions (src/content/editions). */
  editionsDir?: string;
  /** Critic reviews scraped this week; the only allowed source of quotes. */
  reviews?: CriticReview[];
  /** Fetch detail pages for the shortlist to get structured dates and prices. */
  enrich?: boolean;
}

const TRIAGE_BATCH_SIZE = 80;
const TRIAGE_CONCURRENCY = 4;
const SHORTLIST_PER_CATEGORY = 20;
const TRIAGE_MIN_SCORE = 50;

const REVIEW_SOURCE_NAMES: Record<string, string> = {
  ipsilon: 'Ípsilon / Público',
  'timeout-reviews': 'Time Out Lisboa',
  blitz: 'Blitz',
  artecapital: 'Artecapital',
};

const TriageSchema = z.object({
  candidates: z.array(
    z.object({
      ref: z.number(),
      category: z.string(),
      score: z.number(),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
    })
  ),
});

const EditorSchema = z.object({
  introText: z.string(),
  events: z.array(
    z.object({
      ref: z.number(),
      title: z.string(),
      category: z.string(),
      venue: z.string(),
      venueNeighborhood: z.string(),
      dates: z.string(),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      status: z.string(),
      time: z.string().nullable(),
      price: z.string().nullable(),
      blurb: z.string(),
      tags: z.array(z.string()),
      aiScore: z.number(),
      reviewRef: z.number().nullable(),
    })
  ),
});

type TriageCandidate = z.infer<typeof TriageSchema>['candidates'][number];
type EditorEvent = z.infer<typeof EditorSchema>['events'][number];

interface ShortlistItem {
  raw: RawEvent;
  triage: TriageCandidate;
  details?: EventDetails;
  seen: number;
}

function isCategory(value: string): value is Category {
  return (CATEGORIES as string[]).includes(value);
}

function isoDay(value: string | null | undefined): string | undefined {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
}

type Effort = 'low' | 'medium' | 'high';

/**
 * One structured-output call. Streamed so a generous max_tokens is safe:
 * models that think by default spend part of the budget before the JSON,
 * and a tight cap truncates the answer.
 */
async function parseStructured<T extends z.ZodType>(
  client: Anthropic,
  params: {
    model: string;
    maxTokens: number;
    effort: Effort;
    prompt: string;
    schema: T;
    label: string;
  }
): Promise<z.infer<T>> {
  const response = await client.messages
    .stream({
      model: params.model,
      max_tokens: params.maxTokens,
      system: CURATOR_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: params.prompt }],
      output_config: { effort: params.effort, format: zodOutputFormat(params.schema) },
    })
    .finalMessage();

  if (response.stop_reason === 'max_tokens') {
    throw new Error(`[curator] ${params.label}: output truncated at max_tokens`);
  }
  if (response.stop_reason === 'refusal') {
    throw new Error(`[curator] ${params.label}: model refused the request`);
  }
  const text = response.content.find((block) => block.type === 'text');
  if (!text || text.type !== 'text') {
    throw new Error(`[curator] ${params.label}: no text in response`);
  }
  return params.schema.parse(JSON.parse(text.text));
}

/** Stage 1: discard noise and extract category, score and dates per batch. */
async function triage(
  client: Anthropic,
  events: RawEvent[],
  weekStart: string,
  weekEnd: string
): Promise<TriageCandidate[]> {
  const batches: Array<{ offset: number; items: RawEvent[] }> = [];
  for (let i = 0; i < events.length; i += TRIAGE_BATCH_SIZE) {
    batches.push({ offset: i, items: events.slice(i, i + TRIAGE_BATCH_SIZE) });
  }
  console.log(`[curator] Triage: ${events.length} events in ${batches.length} batch(es)`);

  const candidates: TriageCandidate[] = [];
  let failed = 0;
  const queue = [...batches];

  async function runBatch(batch: { offset: number; items: RawEvent[] }) {
    const items = batch.items.map((e, i) => ({
      ref: batch.offset + i,
      title: e.title,
      desc: e.rawDescription?.slice(0, 300) || '',
      venue: e.venue || '',
      date: e.dateText || '',
      startDate: e.startDate || '',
      endDate: e.endDate || '',
      time: e.timeText || '',
      price: e.priceText || '',
      category: e.category || '',
      source: e.source,
    }));
    const label = `triage batch @${batch.offset}`;
    const prompt = buildTriagePrompt(JSON.stringify(items), weekStart, weekEnd);

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const result = await parseStructured(client, {
          model: SONNET_MODEL,
          maxTokens: 32000,
          effort: 'low',
          prompt,
          schema: TriageSchema,
          label,
        });
        const max = batch.offset + batch.items.length;
        candidates.push(
          ...result.candidates.filter(
            (c) => Number.isInteger(c.ref) && c.ref >= batch.offset && c.ref < max
          )
        );
        return;
      } catch (error) {
        console.error(`[curator] ${label} failed (attempt ${attempt}):`, error);
      }
    }
    failed++;
  }

  async function worker() {
    for (let batch = queue.shift(); batch; batch = queue.shift()) {
      await runBatch(batch);
    }
  }
  await Promise.all(Array.from({ length: TRIAGE_CONCURRENCY }, worker));

  if (failed > batches.length / 3) {
    throw new Error(`[curator] Triage failed for ${failed}/${batches.length} batches`);
  }
  console.log(`[curator] Triage kept ${candidates.length} candidates (${failed} batch(es) failed)`);
  return candidates;
}

/** Top candidates per category, so no category is starved before the editorial pass. */
export function buildShortlist(
  events: RawEvent[],
  candidates: TriageCandidate[],
  history: EditionHistory
): ShortlistItem[] {
  const shortlist: ShortlistItem[] = [];
  const taken = new Set<number>();

  for (const category of CATEGORIES) {
    candidates
      .filter((c) => c.category === category && c.score >= TRIAGE_MIN_SCORE && !taken.has(c.ref))
      .sort((a, b) => b.score - a.score)
      .slice(0, SHORTLIST_PER_CATEGORY)
      .forEach((c) => {
        taken.add(c.ref);
        const raw = events[c.ref];
        shortlist.push({
          raw,
          triage: c,
          seen: history.appearances.get(canonicalUrl(raw.url)) || 0,
        });
      });
  }
  return shortlist;
}

/**
 * Turn the editor's output into publishable events. Everything that can be
 * taken from scraped data (URL, image, source, quotes) is copied from it
 * rather than trusted from the model, so it cannot be invented.
 */
export function assembleEvents(
  edited: EditorEvent[],
  shortlist: ShortlistItem[],
  reviews: CriticReview[],
  weekStart: string,
  weekEnd: string
): CuratedEvent[] {
  const events: CuratedEvent[] = [];
  const used = new Set<number>();

  for (const e of edited) {
    const item = shortlist[e.ref];
    if (!item || used.has(e.ref) || !isCategory(e.category)) continue;
    used.add(e.ref);

    const details = item.details;
    // Trust order: the source's own structured dates, then the detail page,
    // then what the models read out of free text.
    const startDate =
      item.raw.startDate ||
      details?.startDate ||
      isoDay(e.startDate) ||
      isoDay(item.triage.startDate);
    const endDate =
      item.raw.endDate ||
      details?.endDate ||
      isoDay(e.endDate) ||
      isoDay(item.triage.endDate);

    // Outside the edition window: already over, or not started yet.
    if (endDate && endDate < weekStart) continue;
    if (startDate && startDate > weekEnd) continue;

    const status: CuratedEvent['status'] = startDate
      ? startDate >= weekStart
        ? 'new'
        : 'ongoing'
      : e.status === 'ongoing'
        ? 'ongoing'
        : 'new';

    const review = e.reviewRef !== null ? reviews[e.reviewRef] : undefined;
    const quotable =
      review && review.quote?.trim() && review.sentiment !== 'negative' ? review : undefined;

    events.push({
      id: stableEventId(item.raw.url),
      title: e.title.trim(),
      category: e.category,
      venue: e.venue.trim() || details?.venue || item.raw.venue || '',
      venueNeighborhood: e.venueNeighborhood.trim() || 'Lisboa',
      dates: e.dates.trim(),
      startDate,
      endDate,
      status,
      time: e.time?.trim() || undefined,
      price: e.price?.trim() || item.raw.priceText || details?.price || undefined,
      blurb: e.blurb.trim(),
      criticSource: quotable
        ? REVIEW_SOURCE_NAMES[quotable.source] || quotable.source
        : undefined,
      criticQuote: quotable?.quote.trim(),
      originalUrl: item.raw.url,
      imageUrl: details?.imageUrl || item.raw.imageUrl,
      source: item.raw.source,
      tags: e.tags.slice(0, 4),
      aiScore: Math.max(1, Math.min(100, Math.round(e.aiScore))),
      featured: false,
    });
  }
  return events;
}

/**
 * AI-powered event curator.
 *
 *   dedupe → triage (cheap model, batched) → shortlist per category
 *   → enrich from detail pages → one editorial pass (best model)
 *   → deterministic assembly and selection caps
 */
export async function curateEvents(
  rawEvents: RawEvent[],
  weekStart: string,
  weekEnd: string,
  options: CurationOptions = {}
): Promise<CurationResult> {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error('ANTHROPIC_API_KEY not set. Export it or add to pipeline/.env');
  }
  const client = new Anthropic();
  const reviews = (options.reviews || []).slice(0, 60);

  const events = dedupeRawEvents(rawEvents);
  console.log(`[curator] ${rawEvents.length} raw events → ${events.length} after dedupe`);

  const history: EditionHistory =
    options.editionsDir && options.weekId
      ? loadEditionHistory(options.editionsDir, options.weekId)
      : { appearances: new Map(), previousUrls: new Set() };

  const candidates = await triage(client, events, weekStart, weekEnd);
  const shortlist = buildShortlist(events, candidates, history);
  console.log(`[curator] Shortlist: ${shortlist.length} events`);
  if (shortlist.length === 0) {
    throw new Error('[curator] Triage produced an empty shortlist');
  }

  if (options.enrich !== false) {
    // Sources with structured dates (the Agenda LX API) need no detail fetch.
    const details = await enrichEvents(
      shortlist.filter((s) => !s.raw.startDate).map((s) => s.raw)
    );
    for (const item of shortlist) item.details = details.get(item.raw.url);
  }

  const feedbackContext = await buildFeedbackContext(join(resolve('.'), '.cache'));
  if (feedbackContext) console.log('[curator] Feedback context loaded');

  const shortlistJson = JSON.stringify(
    shortlist.map((item, ref) => ({
      ref,
      title: item.raw.title,
      desc: (item.details?.description || item.raw.rawDescription || '').slice(0, 600),
      venue: item.details?.venue || item.raw.venue || '',
      neighborhood: item.raw.neighborhood || '',
      dateText: item.raw.dateText || '',
      startDate: item.raw.startDate || item.details?.startDate || item.triage.startDate || null,
      endDate: item.raw.endDate || item.details?.endDate || item.triage.endDate || null,
      time: item.raw.timeText || '',
      price: item.details?.price || item.raw.priceText || '',
      category: item.triage.category,
      triageScore: item.triage.score,
      source: item.raw.source,
      seen: item.seen,
    }))
  );

  const reviewsJson =
    reviews.length > 0
      ? JSON.stringify(
          reviews.map((r, ref) => ({
            ref,
            source: REVIEW_SOURCE_NAMES[r.source] || r.source,
            title: r.title,
            eventTitle: r.eventTitle || '',
            artist: r.artist || '',
            venue: r.venue || '',
            sentiment: r.sentiment,
            quote: r.quote,
          }))
        )
      : null;

  const edited = await parseStructured(client, {
    model: OPUS_MODEL,
    maxTokens: 64000,
    effort: 'high',
    prompt: buildEditorPrompt({ shortlistJson, reviewsJson, weekStart, weekEnd, feedbackContext }),
    schema: EditorSchema,
    label: 'editor',
  });

  const assembled = assembleEvents(edited.events, shortlist, reviews, weekStart, weekEnd);
  const previousIds = new Set([...history.previousUrls].map(stableEventId));
  const finalEvents = selectEdition(assembled, previousIds);

  console.log(
    `[curator] Editor returned ${edited.events.length}, published ${finalEvents.length} ` +
      `(${finalEvents.filter((e) => e.status === 'new').length} new)`
  );

  return { introText: edited.introText.trim(), events: finalEvents };
}
