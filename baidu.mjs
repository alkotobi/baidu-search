#!/usr/bin/env node
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  scrape, serpUrl, CAPTCHA_RE, CONTEXT_OPTIONS, RESULT_SELECTOR,
} from './lib/scrape.mjs';

const VALUE_FLAGS = new Set([
  'pages', 'limit', 'timeout', 'delay', 'concurrency', 'profile', 'query',
]);

const parseArgs = (argv) => {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq !== -1) {
      flags[a.slice(2, eq)] = a.slice(eq + 1);
      continue;
    }
    const name = a.slice(2);
    // Only value-taking flags consume the next token, so `--json "q"` still works.
    if (VALUE_FLAGS.has(name)) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) flags[name] = true;
      else { flags[name] = next; i++; }
    } else {
      flags[name] = true;
    }
  }
  return { flags, positional };
};

const { flags, positional } = parseArgs(process.argv.slice(2));
const num = (v, d) => (v === undefined || v === true || Number.isNaN(Number(v)) ? d : Number(v));

const query = (typeof flags.query === 'string' ? flags.query : positional.join(' ')).trim();
const pages = Math.max(1, Math.min(10, num(flags.pages, 1)));
const limit = num(flags.limit, Infinity);
const timeout = num(flags.timeout, 30000);
const delay = num(flags.delay, 700);
const concurrency = Math.max(1, num(flags.concurrency, 5));
const resolveAll = flags.resolve === true || flags.resolve === 'true';
const profile = typeof flags.profile === 'string' ? flags.profile : null;

if (flags.help || !query) {
  console.log(`baidu-search — search Baidu and fetch organic results

usage:
  node baidu.mjs <query...> [options]

options:
  --pages N        result pages to crawl (1-10, 10 per page)   default 1
  --limit N        stop after N results
  --json           output raw JSON
  --resolve        always resolve baidu.com/link?url= redirects over the network
  --headed         run a visible browser (use this to clear a captcha)
  --profile PATH   persist/reuse cookies, so a solved captcha sticks
  --timeout MS     per-navigation timeout                     default 30000
  --delay MS       pause between pages                        default 700
  --concurrency N  parallel redirect resolutions              default 5
  --no-snippet     omit snippets from the output
  -h, --help       show this message

examples:
  node baidu.mjs "puppeteer vs playwright"
  node baidu.mjs "vue 3 教程" --pages 3 --json
  node baidu.mjs playwright --resolve --profile .baidu-profile.json`);
  process.exit(flags.help ? 0 : 1);
}

const mapLimit = async (items, max, fn) => {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(max, items.length) }, async () => {
    while (cursor < items.length) {
      const i = cursor++;
      try { out[i] = await fn(items[i], i); } catch { out[i] = null; }
    }
  });
  await Promise.all(workers);
  return out;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const statePath = () => (profile && existsSync(profile) ? profile : undefined);

const browser = await chromium.launch({
  headless: !flags.headed,
  args: ['--disable-blink-features=AutomationControlled', '--no-sandbox'],
});

const existing = statePath();
const ctx = await browser.newContext({
  ...CONTEXT_OPTIONS,
  ...(existing ? { storageState: existing } : {}),
});
await ctx.addInitScript(() => {
  Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
});

const page = await ctx.newPage();

const collected = new Map();
let results = [];
let blocked = false;
let stale = 0;

try {
  for (let p = 0; p < pages; p++) {
    if (collected.size >= limit) break;

    await page.goto(serpUrl(query, p), { waitUntil: 'domcontentloaded', timeout });

    let ready = true;
    try {
      await page.waitForSelector(RESULT_SELECTOR, { timeout: Math.min(10000, timeout) });
    } catch {
      ready = false;
    }

    if (!ready) {
      // Baidu bounces to wappass.baidu.com on a block, so check the URL first,
      // then fall back to the rendered challenge text.
      const body = await page.innerText('body').catch(() => '');
      if (/wappass\.baidu\.com|verify\.baidu\.com/i.test(page.url()) || CAPTCHA_RE.test(body)) {
        blocked = true;
        break;
      }
      if (++stale >= 2) break;
      continue;
    }

    const found = await page.evaluate(scrape);
    if (!found.length) {
      if (++stale >= 2) break;
      continue;
    }
    stale = 0;

    for (const r of found) {
      const key = r.url || r.redirect || r.title;
      if (!collected.has(key)) collected.set(key, r);
    }
    if (p < pages - 1) await sleep(delay + Math.random() * delay * 0.6);
  }

  const all = [...collected.values()];

  // `mu` already holds the final URL for most hits; only fall back to the network
  // when it is missing, or when the caller explicitly asked with --resolve.
  const pending = all.filter((r) => resolveAll || !r.url);
  if (pending.length) {
    const resolved = await mapLimit(pending, concurrency, async (r) => {
      const target = r.redirect || r.url;
      if (!target) return null;
      try {
        const resp = await ctx.request.get(target, {
          headers: { referer: 'https://www.baidu.com/' },
          maxRedirects: 0,
          timeout: 10000,
        });
        return resp.headers()['location'] || target;
      } catch {
        return target;
      }
    });
    pending.forEach((r, i) => {
      if (resolved[i]) r.url = resolved[i];
    });
  }

  results = all
    .filter((r) => r.url && !/nourl\.ubs\.baidu\.com/i.test(r.url))
    .slice(0, Number.isFinite(limit) ? limit : undefined);

  if (profile) {
    try {
      await mkdir(dirname(profile) || '.', { recursive: true });
      await writeFile(profile, await ctx.storageState());
    } catch {}
  }
} finally {
  await browser.close();
}

if (blocked) {
  console.error(
    'blocked: Baidu served a captcha/verification page.\n' +
      '  → re-run with --headed, solve it in the window, then re-run with\n' +
      '    --profile .baidu-profile.json to reuse the cleared session.'
  );
  process.exit(2);
}

if (flags.json) {
  console.log(JSON.stringify({ query, count: results.length, results }, null, 2));
  process.exit(0);
}

if (!results.length) {
  console.error(`no results for "${query}"`);
  process.exit(1);
}

if (flags['no-snippet']) for (const r of results) delete r.snippet;

console.log(`\n"${query}" — ${results.length} result${results.length === 1 ? '' : 's'}\n`);
for (const [i, r] of results.entries()) {
  console.log(`${i + 1}. ${r.title}${r.pos !== i + 1 ? `   (pos ${r.pos})` : ''}`);
  console.log(`   ${r.url}`);
  if (r.snippet) console.log(`   ${r.snippet}`);
  console.log();
}
