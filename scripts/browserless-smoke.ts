import 'dotenv/config';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';

/**
 * Browserless smoke runner: opens a public page in a managed Browserless
 * browser (remote Chromium over CDP), prints its title and saves a screenshot.
 *
 *   BROWSERLESS_TOKEN="..."        (in .env / .env.local, or the shell env)
 *   BROWSERLESS_ENDPOINT="..."     (optional, defaults to US West)
 *
 *   npx tsx scripts/browserless-smoke.ts
 *   npx tsx scripts/browserless-smoke.ts --url https://example.org --out artifacts/example.png
 *
 * The token is a server-side secret: no VITE_ prefix, so it never reaches the
 * browser bundle. Setup notes: docs/BROWSERLESS.md
 */

const DEFAULT_ENDPOINT = 'wss://production-sfo.browserless.io';
const DEFAULT_URL = 'https://example.com';
const DEFAULT_OUT = 'artifacts/browserless-smoke.png';
const NAV_TIMEOUT_MS = 45_000;

function flag(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : process.argv[index + 1];
  return value && !value.startsWith('--') ? value : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Keeps the token out of logs while still showing which region was used. */
function describeEndpoint(endpoint: string): string {
  try {
    const url = new URL(endpoint);
    return `${url.protocol}//${url.host}`;
  } catch {
    return '(unparseable endpoint)';
  }
}

async function main(): Promise<void> {
  const token = process.env.BROWSERLESS_TOKEN?.trim();
  if (!token) {
    console.error('BROWSERLESS_TOKEN is not set. Get a token from https://browserless.io/account/ and put it in .env.local (see docs/BROWSERLESS.md).');
    process.exitCode = 1;
    return;
  }

  const base = process.env.BROWSERLESS_ENDPOINT?.trim() || DEFAULT_ENDPOINT;
  const target = new URL(base);
  target.searchParams.set('token', token);

  const pageUrl = flag('url') ?? DEFAULT_URL;
  const outFile = path.resolve(flag('out') ?? DEFAULT_OUT);

  console.log(`Connecting to ${describeEndpoint(base)} …`);
  const browser = await chromium.connectOverCDP(target.toString(), { timeout: NAV_TIMEOUT_MS });

  try {
    console.log(`Connected to Browserless (Chromium ${browser.version()}).`);
    // Reuse the default context: a new one would not inherit the remote launch settings.
    const context = browser.contexts()[0] ?? (await browser.newContext());
    const page = await context.newPage();

    const response = await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
    const title = await page.title();
    console.log(`HTTP ${response?.status() ?? '-'} — ${pageUrl}`);
    console.log(`Title: ${title || '(empty)'}`);

    const screenshot = await page.screenshot({ fullPage: false });
    await mkdir(path.dirname(outFile), { recursive: true });
    await writeFile(outFile, screenshot);
    console.log(`Screenshot saved: ${path.relative(process.cwd(), outFile)} (${screenshot.length} bytes)`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`Browserless run failed: ${errorMessage(error)}`);
  process.exitCode = 1;
});
