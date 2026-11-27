export const RESULT_SELECTOR = '#content_left .result, #content_left .c-container';

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const DEFAULT_UA = UA;

export const CONTEXT_OPTIONS = {
  userAgent: UA,
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
  viewport: { width: 1440, height: 900 },
};

export const serpUrl = (query, page = 0, perPage = 10) =>
  `https://www.baidu.com/s?ie=utf-8&wd=${encodeURIComponent(query)}&pn=${page * perPage}`;

export const CAPTCHA_RE = /安全验证|请输入验证码|百度安全验证|antispider|请完成验证/;

/**
 * Runs inside the page. Baidu rotates hashed class suffixes (e.g. `siteLink_9TPP3`,
 * `source-container-pc_6R70n`), so selectors match on stable unhashed prefixes.
 */
export const scrape = () => {
  const norm = (s) =>
    (s || '')
      .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

  const SOURCE_SEL = [
    '.c-showurl', '.cosc-source', '[class*="c-showurl"]', '[class*="cosc-source"]',
    '[class*="source-container"]', '[class*="struct-source"]', '[class*="siteLink"]',
    'cite',
  ].join(', ');

  const seen = new Set();
  const out = [];

  for (const el of document.querySelectorAll('#content_left .result, #content_left .c-container')) {
    if (seen.has(el)) continue;
    seen.add(el);

    const cls = String(el.className || '');
    if (/ec_tuiguang|ec-ad|tuiguang|advertisement/i.test(cls)) continue;
    if (el.getAttribute('data-is-ad') === '1') continue;

    const a = el.querySelector('h3 a');
    if (!a) continue;

    const title = norm(a.innerText || a.textContent);
    if (!title || title.length < 2) continue;

    let href = a.getAttribute('href') || '';
    if (href && !/^https?:/i.test(href)) {
      try { href = new URL(href, location.origin).href; } catch { href = ''; }
    }

    // `mu` is the canonical target and is plaintext for organic hits; the 翻译/百科
    // cards point it at a nourl.ubs.baidu.com placeholder, which is not a real result.
    let mu = norm(el.getAttribute('mu'));
    if (mu && /nourl\.ubs\.baidu\.com/i.test(mu)) mu = '';
    const redirect = /baidu\.com\/link\?/i.test(href) ? href : null;

    const sourceEl = el.querySelector(SOURCE_SEL);
    const source = norm(sourceEl?.innerText || sourceEl?.textContent);

    const lines = String(el.innerText || '')
      .split('\n')
      .map(norm)
      .filter(Boolean);

    // Drop the title and the source label, keep whatever abstract remains.
    let rest = lines.slice();
    const ti = rest.findIndex((l) => title.startsWith(l) || l.startsWith(title));
    if (ti !== -1) {
      let consumed = 0;
      while (ti < rest.length && consumed < title.length) {
        consumed += rest[ti].length;
        rest.splice(ti, 1);
      }
    } else {
      rest = rest.filter((l) => l !== title);
    }
    rest = rest.filter((l) => l !== source && !/^\d{1,3}$/.test(l));
    const snippet = rest.join(' ').slice(0, 400);

    out.push({
      pos: Number(el.getAttribute('id')) || out.length + 1,
      title,
      url: mu || null,
      redirect,
      display_url: source || null,
      snippet,
      template: el.getAttribute('tpl') || null,
    });
  }
  return out;
};
