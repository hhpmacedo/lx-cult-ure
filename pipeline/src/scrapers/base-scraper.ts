import type { RawEvent, Scraper } from '../types.js';
import type { Browser, Page } from 'playwright';
import { launchBrowser } from '../lib/browser.js';

/**
 * Base class for web scrapers using Playwright.
 * Each source website extends this and implements extractEvents().
 */
export abstract class BaseScraper implements Scraper {
  abstract id: string;
  abstract name: string;
  abstract baseUrl: string;

  protected browser: Browser | null = null;
  protected page: Page | null = null;

  async init(): Promise<void> {
    const { browser, context } = await launchBrowser();
    this.browser = browser;
    this.page = await context.newPage();
  }

  async cleanup(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      this.page = null;
    }
  }

  async scrape(): Promise<RawEvent[]> {
    try {
      await this.init();
      console.log(`[${this.id}] Scraping ${this.baseUrl}...`);
      const events = await this.extractEvents();
      console.log(`[${this.id}] Found ${events.length} events`);
      return events.map((e) => ({
        ...e,
        source: this.id,
        scrapedAt: new Date().toISOString(),
      }));
    } catch (error) {
      console.error(`[${this.id}] Scrape failed:`, error);
      return [];
    } finally {
      await this.cleanup();
    }
  }

  protected abstract extractEvents(): Promise<RawEvent[]>;

  /**
   * Navigate to URL with retry logic
   */
  protected async goto(url: string, retries = 2): Promise<void> {
    for (let i = 0; i <= retries; i++) {
      try {
        await this.page!.goto(url, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });
        return;
      } catch (error) {
        if (i === retries) throw error;
        console.log(`[${this.id}] Retry ${i + 1} for ${url}`);
        await new Promise((r) => setTimeout(r, 2000 * (i + 1)));
      }
    }
  }

  /**
   * Wait for and scroll to load lazy content
   */
  protected async scrollToLoad(maxScrolls = 3): Promise<void> {
    for (let i = 0; i < maxScrolls; i++) {
      await this.page!.evaluate(() =>
        window.scrollBy(0, window.innerHeight)
      );
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
