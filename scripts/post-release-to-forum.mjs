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

export function formatReleaseLabel(release) {
  const name = (release?.name || '').trim();
  const tag = (release?.tag_name || '').trim();
  if (name && tag && !name.includes(tag)) return `${name} (${tag})`;
  return name || tag || 'Новый релиз';
}

function androidAssets(release) {
  return (Array.isArray(release?.assets) ? release.assets : []).filter(
    (asset) => /\.apk$/i.test(asset.name || '') && asset.browser_download_url && (!asset.state || asset.state === 'uploaded'),
  );
}

// Use the latest already published stable Android build when this release has no APK.
export function fallbackAndroidRelease(release, history = []) {
  if (androidAssets(release).length) return null;
  const currentDate = Date.parse(release?.published_at || '');
  return history.filter((item) =>
    item.tag_name !== release?.tag_name && !item.draft && !item.prerelease &&
    androidAssets(item).length > 0 && Number.isFinite(Date.parse(item.published_at || '')) &&
    (!Number.isFinite(currentDate) || Date.parse(item.published_at) <= currentDate),
  ).sort((a,b) => Date.parse(b.published_at) - Date.parse(a.published_at))[0] || null;
}

export function formatForumPost(release, previousAndroidRelease = null) {
  const label = formatReleaseLabel(release);
  const parts = [`[size=120][b]${label}[/b][/size]`];

  const bodyBb = markdownToPhpBbCode(release?.body || '');
  if (bodyBb) {
    parts.push('', bodyBb);
  }

  const assets = Array.isArray(release?.assets) ? release.assets : [];
  if (assets.length) {
    parts.push('', '[b]Файлы для скачивания:[/b]', '[list]');
    for (const a of assets) {
      const mb = typeof a.size === 'number' ? ` (${(a.size / (1024 * 1024)).toFixed(1)} МБ)` : '';
      parts.push(`[*][url=${a.browser_download_url}]${a.name}[/url]${mb}`);
    }
    parts.push('[/list]');
  }

  const fallback = fallbackAndroidRelease(release, previousAndroidRelease ? [previousAndroidRelease] : []);
  if (fallback) {
    parts.push('', `[b]Android (последняя доступная версия ${fallback.tag_name}, без обновления):[/b]`, '[list]');
    for (const a of androidAssets(fallback)) {
      parts.push(`[*][url=${a.browser_download_url}]${a.name}[/url]`);
    }
    parts.push('[/list]');
  }

  if (release?.html_url) {
    parts.push('', `[url=${release.html_url}]Страница релиза на GitHub[/url]`);
  }

  return {
    subject: label,
    message: parts.join('\n'),
  };
}

export function formatShortReply(release, headerPostUrl) {
  const label = formatReleaseLabel(release);
  const lines = [`Вышло обновление [b]${label}[/b].`];
  if (headerPostUrl) {
    lines.push(`Актуальное описание и ссылки для скачивания — [url=${headerPostUrl}]в шапке темы[/url].`);
  } else if (release?.html_url) {
    lines.push(`Подробнее — [url=${release.html_url}]на GitHub[/url].`);
  }
  return lines.join('\n');
}

export function normalizeTopicFirstPageUrl(rawUrl) {
  const parsed = new URL(rawUrl);
  parsed.hash = '';
  parsed.searchParams.delete('start');
  parsed.searchParams.delete('p');
  parsed.searchParams.delete('sid');
  return parsed.toString();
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

async function resolvePreviousAndroidRelease(release) {
  if (androidAssets(release).length) return null;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error('GITHUB_REPOSITORY is required to preserve Android downloads.');
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'FlprogWebUI-Forum-Publisher' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const history = [];
  for (let page = 1; ; page++) {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`, { headers });
    if (!res.ok) throw new Error(`Failed to check previous Android releases (${res.status})`);
    const releases = await res.json();
    history.push(...releases);
    if (releases.length < 100) break;
  }
  return fallbackAndroidRelease(release, history);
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

async function submitPhpBbPost(page, { subject, message, stageLabel }) {
  await assertNoCaptcha(page, stageLabel);

  const subjectInput = page.locator('input[name="subject"]');
  if (subject && (await subjectInput.count()) && (await subjectInput.isVisible())) {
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
    throw new Error(`Forum post rejected (${stageLabel}): ${postError.trim()}`);
  }

  if (!page.url().includes('viewtopic.php')) {
    throw new Error(`Unexpected URL after ${stageLabel}: ${page.url()}`);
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
  const previousAndroidRelease = await resolvePreviousAndroidRelease(release);
  const { subject, message } = formatForumPost(release, previousAndroidRelease);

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

    if (targetUrl.includes('viewforum.php')) {
      console.log(`[forum] Creating new topic in ${targetUrl}...`);
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const postLink = page.locator('a[href*="posting.php?mode=post"]').first();
      if (!(await postLink.count())) {
        throw new Error(`Could not find new-topic link on ${page.url()}`);
      }
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
        postLink.click(),
      ]);
      await submitPhpBbPost(page, { subject, message, stageLabel: 'creating topic' });
      console.log(`[forum] Created release topic: ${page.url()}`);
      return;
    }

    const topicFirstPageUrl = normalizeTopicFirstPageUrl(targetUrl);
    console.log(`[forum] Opening topic page 1: ${topicFirstPageUrl}...`);
    await page.goto(topicFirstPageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

    const firstPost = page.locator('div.post[id^="p"]').first();
    if (!(await firstPost.count())) {
      throw new Error(`Could not find the first post on ${page.url()}`);
    }

    const firstPostId = await firstPost.getAttribute('id');
    const editLink = firstPost.locator('a[href*="posting.php?mode=edit"]').first();
    if (!(await editLink.count())) {
      throw new Error(
        `Edit button not found on the first post (${firstPostId || 'unknown'}). Check topic ownership or forum edit permissions.`,
      );
    }

    const headerPostUrl = firstPostId ? `${topicFirstPageUrl}#${firstPostId}` : topicFirstPageUrl;

    console.log(`[forum] Updating header post ${firstPostId}...`);
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
      editLink.click(),
    ]);
    await submitPhpBbPost(page, { subject, message, stageLabel: 'editing first post' });
    console.log(`[forum] Header post updated: ${headerPostUrl}`);

    console.log(`[forum] Posting short update notice to topic...`);
    await page.goto(topicFirstPageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const replyLink = page.locator('a[href*="posting.php?mode=reply"]').first();
    if (!(await replyLink.count())) {
      throw new Error(`Could not find reply link on ${page.url()}`);
    }
    await Promise.all([
      page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
      replyLink.click(),
    ]);

    const shortReply = formatShortReply(release, headerPostUrl);
    await submitPhpBbPost(page, { subject: '', message: shortReply, stageLabel: 'posting short reply' });
    console.log(`[forum] Published short update reply: ${page.url()}`);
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
