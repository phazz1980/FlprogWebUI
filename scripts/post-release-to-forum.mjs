import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOGIN_URL = 'https://forum.flprog.ru/ucp.php?mode=login';

/**
 * Конвертирует Markdown описания релиза GitHub в phpBB BBCode.
 */
export function markdownToPhpBbCode(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let inList = false;
  let inCodeBlock = false;

  const closeList = () => {
    if (inList) {
      out.push('[/list]');
      inList = false;
    }
  };

  const formatInline = (text) =>
    text
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '[url=$2]$1[/url]')
      .replace(/`([^`]+)`/g, '[b]$1[/b]')
      .replace(/\*\*([^*]+)\*\*/g, '[b]$1[/b]')
      .replace(/\*([^*]+)\*/g, '[i]$1[/i]');

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    if (/^```/.test(line.trim())) {
      closeList();
      if (!inCodeBlock) {
        out.push('[code]');
        inCodeBlock = true;
      } else {
        out.push('[/code]');
        inCodeBlock = false;
      }
      continue;
    }

    if (inCodeBlock) {
      out.push(line);
      continue;
    }

    const headingMatch = line.match(/^#{1,6}\s+(.+)$/);
    if (headingMatch) {
      closeList();
      out.push(`[b]${formatInline(headingMatch[1].trim())}[/b]`);
      continue;
    }

    const listMatch = line.match(/^\s*[-*]\s+(.+)$/);
    if (listMatch) {
      if (!inList) {
        out.push('[list]');
        inList = true;
      }
      out.push(`[*]${formatInline(listMatch[1].trim())}`);
      continue;
    }

    closeList();
    out.push(formatInline(line));
  }

  closeList();
  if (inCodeBlock) out.push('[/code]');
  return out.join('\n').trim();
}

export function formatForumPost(release) {
  const title = release.name || release.tag_name || 'Новый релиз';
  const parts = [`[size=120][b]Вышел релиз ${title}[/b][/size]`];

  const bodyBb = markdownToPhpBbCode(release.body || '');
  if (bodyBb) {
    parts.push('', bodyBb);
  }

  const assets = Array.isArray(release.assets) ? release.assets : [];
  if (assets.length) {
    parts.push('', '[b]Файлы для скачивания:[/b]', '[list]');
    for (const a of assets) {
      const mb = typeof a.size === 'number' ? ` (${(a.size / (1024 * 1024)).toFixed(1)} МБ)` : '';
      parts.push(`[*][url=${a.browser_download_url}]${a.name}[/url]${mb}`);
    }
    parts.push('[/list]');
  }

  if (release.html_url) {
    parts.push('', `[url=${release.html_url}]Страница релиза на GitHub[/url]`);
  }

  return {
    subject: title,
    message: parts.join('\n'),
  };
}

async function resolveRelease() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (eventPath) {
    try {
      const ev = JSON.parse(readFileSync(eventPath, 'utf8'));
      if (ev.release) return ev.release;
    } catch {
      // fallback to GitHub API below
    }
  }

  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) {
    throw new Error('GITHUB_REPOSITORY is not set and no release payload found in GITHUB_EVENT_PATH.');
  }

  const tag = (process.env.RELEASE_TAG || '').trim();
  const apiUrl = tag
    ? `https://api.github.com/repos/${repo}/releases/tags/${encodeURIComponent(tag)}`
    : `https://api.github.com/repos/${repo}/releases/latest`;

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'FlprogWebUI-Forum-Publisher',
  };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }

  const res = await fetch(apiUrl, { headers });
  if (!res.ok) {
    throw new Error(`Failed to fetch GitHub release (${res.status}): ${await res.text()}`);
  }
  return res.json();
}

async function assertNoCaptcha(page, stageLabel) {
  const hasCaptcha = await page.evaluate(() => {
    return Boolean(
      document.querySelector(
        '#captcha, [name*="captcha"], .g-recaptcha, .h-captcha, .cf-turnstile, iframe[src*="captcha"], iframe[src*="turnstile"]',
      ),
    );
  });
  if (hasCaptcha) {
    throw new Error(`CAPTCHA or anti-bot verification detected during ${stageLabel}; aborting.`);
  }
}

async function main() {
  const username = (process.env.FORUM_USERNAME || '').trim();
  const password = process.env.FORUM_PASSWORD || '';
  const targetUrl = (process.env.FORUM_TARGET_URL || '').trim();

  if (!username || !password || !targetUrl) {
    throw new Error('Missing FORUM_USERNAME, FORUM_PASSWORD, or FORUM_TARGET_URL.');
  }

  const release = await resolveRelease();
  const { subject, message } = formatForumPost(release);

  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ locale: 'ru-RU' });
  const page = await context.newPage();

  try {
    console.log(`[forum] Opening login page ${LOGIN_URL}...`);
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await assertNoCaptcha(page, 'login');

    await page.fill('input[name="username"]', username);
    await page.fill('input[name="password"]', password);
    const autoLogin = page.locator('input[name="autologin"]');
    if (await autoLogin.count()) {
      await autoLogin.check().catch(() => {});
    }

    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
      page.click('input[type="submit"][name="login"]'),
    ]);

    const loginError = await page.locator('.error').first().textContent().catch(() => null);
    if (loginError && loginError.trim()) {
      throw new Error(`Forum login failed: ${loginError.trim()}`);
    }

    const loggedIn = (await page.locator('a[href*="mode=logout"]').count()) > 0;
    if (!loggedIn) {
      throw new Error('Forum login did not establish an authenticated session.');
    }
    console.log('[forum] Authenticated successfully.');

    console.log(`[forum] Navigating to ${targetUrl}...`);
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    if (!page.url().includes('posting.php')) {
      const replyLink = page.locator('a[href*="posting.php?mode=reply"]').first();
      const postLink = page.locator('a[href*="posting.php?mode=post"]').first();
      if (targetUrl.includes('viewtopic.php') && (await replyLink.count())) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
          replyLink.click(),
        ]);
      } else if (targetUrl.includes('viewforum.php') && (await postLink.count())) {
        await Promise.all([
          page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
          postLink.click(),
        ]);
      } else {
        throw new Error(`Could not find reply/new-topic link on ${page.url()}`);
      }
    }

    await assertNoCaptcha(page, 'posting');

    const subjectInput = page.locator('input[name="subject"]');
    if ((await subjectInput.count()) && (await subjectInput.isVisible())) {
      const currentSubject = (await subjectInput.inputValue()).trim();
      if (!currentSubject) {
        await subjectInput.fill(subject);
      }
    }

    await page.fill('textarea[name="message"]', message);

    // phpBB отклоняет слишком быструю отправку формы (creation_time)
    await page.waitForTimeout(3500);

    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
      page.click('input[type="submit"][name="post"]'),
    ]);

    const postError = await page.locator('.error').first().textContent().catch(() => null);
    if (postError && postError.trim()) {
      throw new Error(`Forum post rejected: ${postError.trim()}`);
    }

    if (!page.url().includes('viewtopic.php')) {
      throw new Error(`Unexpected URL after posting: ${page.url()}`);
    }

    console.log(`[forum] Published release post: ${page.url()}`);
  } catch (err) {
    await page.screenshot({ path: 'forum-error.png', fullPage: true }).catch(() => {});
    throw err;
  } finally {
    await browser.close();
  }
}

const isCli =
  process.argv[1] &&
  resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();

if (isCli) {
  main().catch((err) => {
    console.error('[forum] Error:', err?.message || err);
    process.exit(1);
  });
}
