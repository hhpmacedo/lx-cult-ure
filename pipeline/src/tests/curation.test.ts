import { describe, it, expect } from 'vitest';
import { dedupeRawEvents, stableEventId, canonicalUrl } from '../curation/normalize.js';
import { selectEdition, DEFAULT_RULES } from '../curation/select.js';
import { assessEdition } from '../curation/quality.js';
import { parseEventJsonLd } from '../curation/enrich.js';
import { assembleEvents, buildShortlist } from '../ai/curator.js';
import { getEditionWindow, isoWeek } from '../lib/week.js';
import { currentRunStart, parseAgendaLxPrice, toRawEvent } from '../scrapers/agenda-lx.js';
import type { CuratedEvent, RawEvent, Category, CriticReview } from '../types.js';

function raw(overrides: Partial<RawEvent>): RawEvent {
  return {
    title: 'Evento',
    rawDescription: '',
    url: 'https://example.pt/evento',
    source: 'test',
    scrapedAt: '2026-12-09T06:00:00Z',
    ...overrides,
  };
}

function curated(overrides: Partial<CuratedEvent>): CuratedEvent {
  return {
    id: 'e-1',
    title: 'Evento',
    category: 'musica-noite',
    venue: 'ZDB',
    venueNeighborhood: 'Bairro Alto',
    dates: '12 Dez',
    blurb: 'Um concerto que vale a deslocação, com uma banda em grande forma.',
    originalUrl: 'https://zdb.pt/evento',
    tags: [],
    aiScore: 80,
    featured: false,
    status: 'new',
    ...overrides,
  };
}

describe('edition window', () => {
  it('starts on the run date and covers 7 days', () => {
    const w = getEditionWindow(new Date('2026-12-09T06:00:00Z'));
    expect(w).toEqual({ weekId: '2026-W50', weekStart: '2026-12-09', weekEnd: '2026-12-15' });
  });

  it('uses the ISO week-year at year boundaries', () => {
    expect(isoWeek('2027-01-01')).toEqual({ year: 2026, week: 53 });
    expect(isoWeek('2024-12-30')).toEqual({ year: 2025, week: 1 });
  });
});

describe('dedupeRawEvents', () => {
  it('drops junk, non-http URLs and merges duplicates keeping the richest', () => {
    const result = dedupeRawEvents([
      raw({ title: 'Menu', url: 'https://a.pt/menu' }),
      raw({ title: 'Sem link', url: '' }),
      raw({ title: 'Concerto de Natal', url: 'https://a.pt/natal', imageUrl: 'https://a.pt/i.jpg' }),
      raw({
        title: 'Concerto de Natal!',
        url: 'https://b.pt/natal',
        rawDescription: 'Descrição longa do concerto',
        venue: 'CCB',
      }),
      raw({ title: 'Outro título', url: 'https://a.pt/natal?utm=1' }),
    ]);
    expect(result).toHaveLength(1);
    expect(result[0].venue).toBe('CCB');
    expect(result[0].imageUrl).toBe('https://a.pt/i.jpg');
  });
});

describe('stableEventId', () => {
  it('is stable across query strings and trailing slashes', () => {
    expect(stableEventId('https://a.pt/Evento/?x=1')).toBe(stableEventId('https://a.pt/evento'));
    expect(canonicalUrl('https://a.pt/e/#top')).toBe('https://a.pt/e');
  });
});

describe('selectEdition', () => {
  const many = (category: Category, n: number, score: number) =>
    Array.from({ length: n }, (_, i) =>
      curated({ id: `${category}-${i}`, category, aiScore: score - i })
    );

  it('caps a dominant category and features one event per category', () => {
    const selected = selectEdition([
      ...many('artes-visuais', 30, 99),
      ...many('musica-noite', 5, 70),
      ...many('literatura', 2, 65),
      ...many('artes-performativas', 4, 68),
    ]);
    const visual = selected.filter((e) => e.category === 'artes-visuais').length;
    expect(visual).toBeLessThanOrEqual(Math.ceil(DEFAULT_RULES.maxEvents * 0.4));
    expect(selected.filter((e) => e.category === 'literatura')).toHaveLength(2);
    expect(selected.filter((e) => e.featured)).toHaveLength(4);
  });

  it('features a new event over a higher-scored ongoing one', () => {
    const selected = selectEdition([
      curated({ id: 'old', aiScore: 95, status: 'ongoing' }),
      curated({ id: 'fresh', aiScore: 80, status: 'new' }),
    ]);
    expect(selected.find((e) => e.featured)?.id).toBe('fresh');
  });

  it('drops low scores and limits carry-overs from the previous edition', () => {
    const events = [
      ...many('artes-visuais', 8, 95),
      ...many('musica-noite', 8, 90),
      curated({ id: 'weak', aiScore: 40 }),
    ];
    const previous = new Set(events.map((e) => e.id));
    const selected = selectEdition(events, previous);
    expect(selected).toHaveLength(DEFAULT_RULES.maxCarryOver);
    expect(selected.find((e) => e.id === 'weak')).toBeUndefined();
  });
});

describe('assessEdition', () => {
  const intro = 'Uma semana cheia, das galerias de Marvila aos palcos do Chiado, com muito para descobrir.';
  const good = (['artes-performativas', 'artes-visuais', 'literatura', 'musica-noite'] as Category[])
    .flatMap((category) => [0, 1, 2].map((i) => curated({ id: `${category}-${i}`, category })));

  it('passes a balanced edition', () => {
    expect(assessEdition({ introText: intro, events: good }).ok).toBe(true);
  });

  it('blocks thin, stale or broken editions', () => {
    const stale = good.map((e) => ({ ...e, status: 'ongoing' as const }));
    expect(assessEdition({ introText: intro, events: stale }).ok).toBe(false);
    expect(assessEdition({ introText: intro, events: good.slice(0, 5) }).ok).toBe(false);

    const placeholder = [...good.slice(1), curated({ originalUrl: 'https://example.com/x' })];
    const report = assessEdition({ introText: intro, events: placeholder });
    expect(report.problems.join(' ')).toContain('placeholder URL');
  });
});

describe('parseEventJsonLd', () => {
  it('extracts dates, venue, price and image from schema.org Event data', () => {
    const html = `<html><head>
      <script type="application/ld+json">{"@type":"WebSite","name":"x"}</script>
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{
        "@type":"TheaterEvent","name":"Peça","startDate":"2026-12-11T21:00:00+00:00",
        "endDate":"2026-12-20","location":{"@type":"Place","name":"São Luiz"},
        "offers":[{"@type":"Offer","price":"12.00"}],"image":["https://x.pt/i.jpg"]}]}</script>
      </head></html>`;
    expect(parseEventJsonLd(html)).toEqual({
      startDate: '2026-12-11',
      endDate: '2026-12-20',
      venue: 'São Luiz',
      price: '12€',
      imageUrl: 'https://x.pt/i.jpg',
      description: undefined,
    });
  });

  it('returns null without Event data or with broken JSON', () => {
    expect(parseEventJsonLd('<script type="application/ld+json">{oops</script>')).toBeNull();
  });
});

describe('assembleEvents', () => {
  const events = [
    raw({ title: 'Peça', url: 'https://saoluiz.pt/peca', imageUrl: 'https://saoluiz.pt/i.jpg' }),
    raw({ title: 'Exposição', url: 'https://maat.pt/expo' }),
  ];
  const candidates = [
    { ref: 0, category: 'artes-performativas', score: 80, startDate: '2026-12-11', endDate: null },
    { ref: 1, category: 'artes-visuais', score: 75, startDate: '2026-10-01', endDate: '2026-12-01' },
  ];
  const shortlist = buildShortlist(events, candidates, {
    appearances: new Map(),
    previousUrls: new Set(),
  });
  const reviews: CriticReview[] = [
    {
      title: 'Crítica',
      sentiment: 'positive',
      quote: 'Um espetáculo raro.',
      url: 'https://publico.pt/c',
      source: 'ipsilon',
      scrapedAt: '',
    },
  ];
  const edited = (ref: number, extra = {}) => ({
    ref,
    title: 'Título',
    category: 'artes-performativas',
    venue: 'Sala',
    venueNeighborhood: 'Chiado',
    dates: '11–20 Dez',
    startDate: null,
    endDate: null,
    status: 'ongoing',
    time: null,
    price: null,
    blurb: 'Texto.',
    tags: ['teatro'],
    aiScore: 88,
    reviewRef: null,
    ...extra,
  });

  it('copies URL, image and quotes from scraped data and derives status from dates', () => {
    const result = assembleEvents(
      [edited(0, { reviewRef: 0 }), edited(7), edited(0)],
      shortlist,
      reviews,
      '2026-12-09',
      '2026-12-15'
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: stableEventId('https://saoluiz.pt/peca'),
      originalUrl: 'https://saoluiz.pt/peca',
      imageUrl: 'https://saoluiz.pt/i.jpg',
      status: 'new',
      criticSource: 'Ípsilon / Público',
      criticQuote: 'Um espetáculo raro.',
    });
  });

  it('drops events that ended before the edition window', () => {
    const visualRef = shortlist.findIndex((s) => s.raw.url === 'https://maat.pt/expo');
    const result = assembleEvents(
      [edited(visualRef, { category: 'artes-visuais' })],
      shortlist,
      [],
      '2026-12-09',
      '2026-12-15'
    );
    expect(result).toHaveLength(0);
  });
});

describe('Agenda LX source', () => {
  it('reads prices out of the serialized price field', () => {
    const one = 'a:1:{i:0;a:2:{s:5:"value";s:2:"12";s:11:"description";s:0:"";}}';
    const range = 'a:1:{i:0;a:2:{s:5:"value";s:5:"22-24";s:11:"description";s:0:"";}}';
    const many =
      'a:2:{i:0;a:2:{s:5:"value";s:4:"4,35";s:11:"description";s:1:"a";}i:1;a:2:{s:5:"value";s:5:"29,20";s:11:"description";s:1:"b";}}';
    expect(parseAgendaLxPrice('free', '')).toBe('Gratuito');
    expect(parseAgendaLxPrice('value', one)).toBe('12€');
    expect(parseAgendaLxPrice('value', range)).toBe('22€–24€');
    expect(parseAgendaLxPrice('value', many)).toBe('4,35€–29,2€');
    expect(parseAgendaLxPrice('unknown', '')).toBeUndefined();
  });

  it('finds the start of the current run, ignoring past years', () => {
    const occurrences = ['2018-11-06', '2018-11-07', '2026-12-02', '2026-12-03', '2026-12-09'];
    expect(currentRunStart(occurrences, '2026-12-09')).toBe('2026-12-02');
    expect(currentRunStart(['2026-12-11'], '2026-12-11')).toBe('2026-12-11');
  });

  it('maps an API item to a raw event with structured dates', () => {
    const event = toRawEvent(
      {
        id: 1,
        title: { rendered: 'Quem matou Edgar Allan Poe &#8211; estreia' },
        subtitle: '',
        description: ['Uma pe&ccedil;a <b>nova</b>.'],
        venue: { sl: { name: 'São Luiz Teatro Municipal' } },
        categories_name_list: { teatro: { name: 'teatro' } },
        featured_media_large: 'https://www.agendalx.pt/i.jpg',
        link: 'https://www.agendalx.pt/events/event/poe/',
        string_dates: '9 dezembro a 20 dezembro 2026',
        occurences: ['2026-12-09', '2026-12-10'],
        StartDate: '2026-12-09',
        LastDate: '2026-12-20',
        price_cat: 'free',
      },
      'now'
    );
    expect(event).toMatchObject({
      title: 'Quem matou Edgar Allan Poe – estreia',
      venue: 'São Luiz Teatro Municipal',
      startDate: '2026-12-09',
      endDate: '2026-12-20',
      priceText: 'Gratuito',
      category: 'teatro',
      source: 'agenda-lx',
    });
  });
});
