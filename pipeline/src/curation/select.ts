import type { Category, CuratedEvent } from '../types.js';

export const CATEGORIES: Category[] = [
  'artes-performativas',
  'artes-visuais',
  'literatura',
  'musica-noite',
];

export interface SelectionRules {
  maxEvents: number;
  minScore: number;
  /** No category may take more than this share of the edition. */
  maxCategoryShare: number;
  /** Max events that were already in the previous edition. */
  maxCarryOver: number;
}

export const DEFAULT_RULES: SelectionRules = {
  maxEvents: 20,
  minScore: 60,
  maxCategoryShare: 0.4,
  maxCarryOver: 6,
};

/**
 * Deterministic safety net on top of the editor model's selection:
 * enforces score floor, category cap and carry-over cap, then picks
 * one featured event per category.
 *
 * `previousIds` are the stable ids of events in the previous edition.
 */
export function selectEdition(
  candidates: CuratedEvent[],
  previousIds: Set<string> = new Set(),
  rules: SelectionRules = DEFAULT_RULES
): CuratedEvent[] {
  const ranked = [...candidates]
    .filter((e) => e.aiScore >= rules.minScore)
    .sort((a, b) => b.aiScore - a.aiScore);

  const seen = new Set<string>();
  const perCategory = new Map<Category, number>();
  const selected: CuratedEvent[] = [];
  let carryOver = 0;

  // The cap is relative to the final size, which we don't know yet;
  // use the best available bound.
  const target = Math.min(rules.maxEvents, ranked.length);
  const categoryCap = Math.max(2, Math.ceil(target * rules.maxCategoryShare));

  for (const event of ranked) {
    if (selected.length >= rules.maxEvents) break;
    if (seen.has(event.id)) continue;

    const count = perCategory.get(event.category) || 0;
    if (count >= categoryCap) continue;

    const isCarryOver = previousIds.has(event.id);
    if (isCarryOver && carryOver >= rules.maxCarryOver) continue;

    seen.add(event.id);
    perCategory.set(event.category, count + 1);
    if (isCarryOver) carryOver++;
    selected.push({ ...event, featured: false });
  }

  // Feature one event per category, preferring something that opens this
  // week over a long-running show readers have had weeks to see.
  for (const category of CATEGORIES) {
    const inCategory = selected.filter((e) => e.category === category);
    const top = inCategory.find((e) => e.status === 'new') ?? inCategory[0];
    if (top) top.featured = true;
  }

  return selected;
}
