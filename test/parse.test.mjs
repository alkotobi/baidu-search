import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { scrape, serpUrl, CAPTCHA_RE, RESULT_SELECTOR } from '../lib/scrape.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, 'fixtures', 'serp.html');

let passed = 0;
let failed = 0;

const check = (name, cond, extra = '') => {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.log(`  FAIL ${name}${extra ? ` — ${extra}` : ''}`);
  }
};

const html = await readFile(fixture, 'utf8');

const browser = await chromium.launch();
const page = await browser.newPage();
await page.setContent(
  `<!doctype html><html lang="zh"><body><div id="content_left">${html}</div></body></html>`,
  { waitUntil: 'domcontentloaded' }
);

console.log('\nserpUrl');
check('encodes the query', serpUrl('vue 3 教程') === `https://www.baidu.com/s?ie=utf-8&wd=${encodeURIComponent('vue 3 教程')}&pn=0`);
check('offsets pages by 10', serpUrl('a', 2) === `https://www.baidu.com/s?ie=utf-8&wd=a&pn=20`);

console.log('\nCAPTCHA_RE');
check('matches 安全验证', CAPTCHA_RE.test('百度安全验证'));
check('matches 请输入验证码', CAPTCHA_RE.test('请输入验证码'));
check('ignores a normal SERP', !CAPTCHA_RE.test('上海天气预报 百度一下'));

console.log('\nselector');
check('RESULT_SELECTOR targets the results column', RESULT_SELECTOR.includes('#content_left'));

const results = await page.evaluate(scrape);

console.log('\nresults');
check('found results', results.length > 0, `got ${results.length}`);
check('every title is non-trivial', results.every((r) => r.title.length >= 2));
check('no zero-width chars leak into titles', results.every((r) => !/[\u200b-\u200f\ufeff]/.test(r.title)));
check('whitespace is collapsed', results.every((r) => !/\s{2,}/.test(r.title) && !/\s{2,}/.test(r.snippet)));

console.log('\nurls');
check('every result has a url', results.every((r) => r.url), results.find((r) => !r.url)?.title);
check('all urls are absolute http(s)', results.every((r) => /^https?:\/\//.test(r.url)));
check('no nourl placeholders survive', results.every((r) => !/nourl\.ubs\.baidu\.com/.test(r.url)));
check('known real domains extracted', results.some((r) => /github\.com/.test(r.url)), 'expected a github.com hit');

console.log('\nsnippets');
check('at least one snippet present', results.some((r) => r.snippet));
check('snippets never repeat the title', results.every((r) => !r.snippet.startsWith(r.title)));
check('snippets are capped at 400 chars', results.every((r) => r.snippet.length <= 400));
check(
  'source label is not glued onto the snippet tail',
  results.filter((r) => r.display_url).every((r) => !r.snippet.endsWith(r.display_url)),
  results.find((r) => r.display_url && r.snippet.endsWith(r.display_url))?.display_url
);

console.log('\npositioning');
check('pos values are ascending', results.every((r, i) => i === 0 || r.pos > results[i - 1].pos));

console.log(`\n${passed} passed, ${failed} failed\n`);
console.log('sample:');
for (const r of results.slice(0, 3)) {
  console.log(`  [${r.pos}] ${r.title}`);
  console.log(`      ${r.url}`);
  console.log(`      source=${r.display_url} tpl=${r.template}`);
  console.log(`      ${r.snippet.slice(0, 90)}...`);
}

await browser.close();
process.exit(failed ? 1 : 0);
