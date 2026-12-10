import { chromium, type Browser, type BrowserContext } from 'playwright';

const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/**
 * Launch Chromium for scraping.
 *
 * Optional environment overrides, for sandboxes and proxied networks:
 *   CHROMIUM_PATH   path to a Chromium binary (when Playwright's own is absent)
 *   HTTPS_PROXY     outbound proxy
 */
export async function launchBrowser(): Promise<{ browser: Browser; context: BrowserContext }> {
  const proxy = process.env.HTTPS_PROXY || process.env.https_proxy;
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || undefined,
    proxy: proxy ? { server: proxy } : undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const context = await browser.newContext({
    userAgent: USER_AGENT,
    locale: 'pt-PT',
    ignoreHTTPSErrors: !!proxy,
  });
  return { browser, context };
}
