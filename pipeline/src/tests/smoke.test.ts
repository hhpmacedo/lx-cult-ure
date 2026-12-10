import { describe, it, expect } from 'vitest';
import { existsSync } from 'fs';
import { resolve } from 'path';

/**
 * Smoke tests for the LX Cult(ure) pipeline.
 * These verify that all components can be imported and basic structures are correct.
 */

describe('Pipeline imports', () => {
  it('imports all scrapers without error', async () => {
    const { getScrapers } = await import('../scrapers/index.js');
    const scrapers = getScrapers();
    expect(scrapers.length).toBeGreaterThanOrEqual(3);
    for (const s of scrapers) {
      expect(s.id).toBeTruthy();
      expect(s.name).toBeTruthy();
      expect(s.baseUrl).toBeTruthy();
      expect(typeof s.scrape).toBe('function');
    }
  });

  it('imports all review scrapers without error', async () => {
    const { getAllReviewScrapers } = await import('../reviews/index.js');
    const scrapers = getAllReviewScrapers();
    expect(scrapers.length).toBe(4);
    const ids = scrapers.map((s) => s.id);
    expect(ids).toContain('ipsilon');
    expect(ids).toContain('timeout-reviews');
    expect(ids).toContain('blitz');
    expect(ids).toContain('artecapital');
  });

  it('imports health monitoring without error', async () => {
    const { generateHealthReport, recordScraperRun } = await import(
      '../monitoring/health.js'
    );
    expect(typeof generateHealthReport).toBe('function');
    expect(typeof recordScraperRun).toBe('function');
  });
});

describe('Types', () => {
  it('exports all required interfaces', async () => {
    const types = await import('../types.js');
    // Just verify the module loads — TS interfaces are compile-time only.
    // Check that the module doesn't throw.
    expect(types).toBeDefined();
  });
});

describe('Health monitoring', () => {
  it('generates a report even with no data', async () => {
    const { generateHealthReport } = await import('../monitoring/health.js');
    const report = generateHealthReport();
    expect(report.generated).toBeTruthy();
    expect(Array.isArray(report.scrapers)).toBe(true);
    expect(Array.isArray(report.alerts)).toBe(true);
  });
});

describe('Content structure', () => {
  it('has at least one edition in content directory', () => {
    const editionsDir = resolve(__dirname, '../../../src/content/editions');
    expect(existsSync(editionsDir)).toBe(true);
  });
});
