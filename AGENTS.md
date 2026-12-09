## Project Overview

LX Cult(ure) is a weekly cultural events newsletter for Lisbon. It combines an Astro static site (frontend) with an AI-powered scraping/curation pipeline, delivered via email through Resend. The legal entity behind the project is Burgundy Avenue, Lda.

## Commands

### Website

```bash
npm install                  # Install site dependencies
npm run dev                  # Dev server
npm run build                # Production build
npm run preview              # Preview production build
```

### Pipeline (run from `pipeline/`)

```bash
npm install                  # Install pipeline dependencies
npx playwright install chromium  # Install browser for scrapers
npm run pipeline             # Full pipeline: scrape → curate → review → publish
npm run pipeline:auto        # Same, with the quality gate instead of human review (CI)
npm run pipeline:scrape      # Scrape events from all sources
npm run pipeline:reviews     # Scrape critic reviews (experimental, opt-in)
npm run pipeline:curate      # AI curation with Claude
npm run pipeline:publish     # Write edition JSON to src/content/editions/
npm test                     # Run tests (vitest)
npx tsc --noEmit             # Type check
```

### Newsletter

```bash
npm run newsletter:preview   # Preview without sending
npm run newsletter:send      # Send production newsletter
```

## Architecture

**Two-package structure**: the site root is an Astro project; `pipeline/` is a separate npm package with its own dependencies and tsconfig. Both need their own `npm install` and `.env` files.

### Data Flow

```
Sources (Agenda LX API + 3 scraped sites, ~450 events)
  → .cache/raw-events.json
  → Curator (pipeline/src/ai/curator.ts):
      dedupe → triage (Sonnet, 80/batch, no prose) → shortlist (top 20 per category)
      → enrich shortlist from detail-page JSON-LD → one editorial pass (Opus)
      → deterministic assembly + selection caps
  → quality gate (auto mode) or human review server
  → publishEdition() → src/content/editions/{weekId}.json
  → Astro static build → Vercel
  → send-newsletter.ts → Resend (Broadcasts API + Segments)
```

### Key Architectural Decisions

- **Content collections**: Weekly editions are JSON files in `src/content/editions/` validated by Zod schema in `src/content.config.ts`. Astro's content loader pattern drives all edition pages.
- **Sources**: Each source implements the `Scraper` interface in `pipeline/src/scrapers/`. The primary one is `agenda-lx.ts`, the city council's agenda, read from its public JSON API (structured dates, venue, price, image; ~300 events a week). Cartaz Cultural, Time Out and Eventbrite are scraped with Playwright and return titles with little structure. The scrape step fails if fewer than 2 sources return events.
- **Critic reviews are opt-in** (`--reviews`): a live check showed the review scrapers return mostly non-review articles, so they stay out of the default run.
- **Two-stage curation**: Triage scores and dates every scraped item cheaply; a single editorial call then sees the whole shortlist, so balance across categories and the intro are decided with the full week in view. Both use structured outputs (`messages.parse` + Zod).
- **The model never supplies facts it could invent**: it refers to events and reviews by `ref` index. URL, image, source and critic quotes are copied from scraped data in `assembleEvents()`. Critic quotes only come from scraped reviews.
- **Deterministic rules live in `pipeline/src/curation/`**: dedupe and stable ids (`normalize.ts`), category and carry-over caps (`select.ts`), the pre-send quality gate (`quality.ts`), edition memory (`history.ts`), JSON-LD parsing (`enrich.ts`). All unit tested.
- **Stable event ids**: `id` is a hash of the event's source URL, so the same event keeps its id across editions. Editions before 2026-W50 used per-edition `evt-NNN` ids; feedback is therefore keyed by edition slug + id.
- **Event status**: `status: 'new' | 'ongoing'` is derived from `startDate` when known (new = starts inside the edition window), otherwise from the model. The site and email split into "Estreias da semana" and "Ainda a decorrer".
- **Edition window**: 7 days starting on the run date (Wednesday to Tuesday). The slug is the ISO week of the run date.
- **Quality gate**: in auto mode an edition is only published and sent if it has at least 10 events, 3 categories, 3 new events and valid URLs. Otherwise the workflow fails, opens a GitHub issue and sends nothing.
- **One pipeline**: `run-pipeline.ts` runs every mode. `--auto` (CI) ends in the quality gate; without it, the run ends in the human review server.
- **Feedback loop**: `/api/feedback` collects user favorites/dismissals that feed back into future curation.
- **Email**: React Email components (`src/emails/WeeklyNewsletter.tsx`) rendered to HTML/text via `@react-email/render`. Sent via Resend Broadcasts API targeting a Segment. The subject leads with the top featured event.

### Event Categories

Four fixed categories: `artes-performativas`, `artes-visuais`, `literatura`, `musica-noite`.

### Path Aliases

`@/*` maps to `src/*` (configured in root tsconfig).

## Conventions

- UI and content are in **Portuguese**; code and comments are in **English**.
- Edition files are named by ISO week: `src/content/editions/{weekId}.json`.
- The weekly pipeline runs automatically via GitHub Actions every Wednesday at 6am UTC. The newsletter is only sent when the run commits a new or changed edition. Run the workflow manually with `dry_run` to get the edition and email preview as artifacts without committing or sending.
- Environment variables: `RESEND_API_KEY`, `RESEND_SEGMENT_ID`, `ANTHROPIC_API_KEY`.
- Both root and `pipeline/` need their own `.env` file with the relevant keys.
