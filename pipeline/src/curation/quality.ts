import type { CuratedEvent } from '../types.js';

export interface QualityReport {
  ok: boolean;
  problems: string[];
  stats: {
    total: number;
    newEvents: number;
    categories: Record<string, number>;
  };
}

export interface QualityThresholds {
  minEvents: number;
  minCategories: number;
  minNewEvents: number;
}

export const DEFAULT_THRESHOLDS: QualityThresholds = {
  minEvents: 10,
  minCategories: 3,
  minNewEvents: 3,
};

/**
 * Gate run before an edition is published and emailed without human review.
 * A failing edition stops the pipeline: sending nothing beats sending a bad issue.
 */
export function assessEdition(
  input: { introText: string; events: CuratedEvent[] },
  thresholds: QualityThresholds = DEFAULT_THRESHOLDS
): QualityReport {
  const problems: string[] = [];
  const { events } = input;

  const categories: Record<string, number> = {};
  for (const e of events) {
    categories[e.category] = (categories[e.category] || 0) + 1;
  }
  const newEvents = events.filter((e) => e.status === 'new').length;

  if (events.length < thresholds.minEvents) {
    problems.push(`only ${events.length} events (min ${thresholds.minEvents})`);
  }
  if (Object.keys(categories).length < thresholds.minCategories) {
    problems.push(
      `only ${Object.keys(categories).length} categories covered (min ${thresholds.minCategories})`
    );
  }
  if (newEvents < thresholds.minNewEvents) {
    problems.push(`only ${newEvents} new events (min ${thresholds.minNewEvents})`);
  }
  if (!input.introText || input.introText.trim().length < 80) {
    problems.push('intro text missing or too short');
  }

  for (const e of events) {
    if (!e.originalUrl || !/^https?:\/\//.test(e.originalUrl)) {
      problems.push(`"${e.title}": missing or invalid URL`);
    } else if (/\/\/(www\.)?example\.(com|org)/.test(e.originalUrl)) {
      problems.push(`"${e.title}": placeholder URL`);
    }
    if (!e.blurb || e.blurb.trim().length < 40) {
      problems.push(`"${e.title}": blurb missing or too short`);
    }
    if (!e.venue?.trim()) {
      problems.push(`"${e.title}": missing venue`);
    }
  }

  return {
    ok: problems.length === 0,
    problems,
    stats: { total: events.length, newEvents, categories },
  };
}
