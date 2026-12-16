import { existsSync, readFileSync } from 'fs';
import { join, resolve } from 'path';

/**
 * Load KEY=VALUE pairs from a .env file into process.env.
 * Variables already set in the environment win.
 */
export function loadEnv(dir: string = resolve('.')): void {
  const envPath = join(dir, '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key, ...rest] = trimmed.split('=');
    const name = key.trim();
    if (process.env[name] === undefined) {
      process.env[name] = rest.join('=').trim();
    }
  }
}
