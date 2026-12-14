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

export function readChangelogSection(tag) {
  if (!tag) return '';
  try {
    const md = readFileSync(resolve(process.cwd(), 'CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n');
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = md.match(new RegExp(`^##\\s+${escaped}\\s*\\n([\\s\\S]*?)(?=^##\\s+|\\Z)`, 'm'));
    return match ? match[1].trim() : '';
  } catch {
    return '';
  }
}

export function formatProgramDescription(repo = process.env.GITHUB_REPOSITORY || 'phazz1980/FlprogWebUI') {
  const safeRepo = (repo || 'phazz1980/FlprogWebUI').trim();
  return [
    '[size=130][b]FlprogWebUI[/b][/size]',
    'Визуальный редактор веб-интерфейсов для контроллеров ESP8266 и ESP32 в [b]FLProg[/b]. Позволяет собрать панель управления и получить готовый скетч ([b].ino[/b]) или пользовательский блок ([b].ubi[/b]) — веб-страница хранится прямо в памяти контроллера и работает в локальной сети без интернета.',
    '',
    '[b]Основные возможности:[/b]',
    '[list]',
    '[*]Визуальный редактор панелей: страницы, карточки, кнопки, переключатели, слайдеры, уставки, списки, индикаторы, графики, датчики, звук и уведомления.',
    '[*]Генерация скетча [b].ino[/b] и готового блока [b].ubi[/b] для импорта в FLProg без ручной правки кода.',
    '[*]Живой предпросмотр собранного интерфейса в браузере (ПК, планшет, телефон) и сжатие веб-страницы в gzip для экономии памяти МК.',
    '[*]Опциональный [b]MQTT[/b] для удалённого управления и клиентское приложение-пульт для Windows и Android.',
    '[*]Онлайн-демо: [url=https://phazz1980.github.io/FlprogWebUI/]phazz1980.github.io/FlprogWebUI[/url]',
    '[/list]',
    '',
    `[img]https://raw.githubusercontent.com/${safeRepo}/master/docs/screenshots/editor.png[/img]`,
    `[img]https://raw.githubusercontent.com/${safeRepo}/master/docs/screenshots/preview.png[/img]`,
  ].join('\n');
}

export function formatForumPost(release, options = {}) {
  const title = release.name || release.tag_name || 'Новый релиз';
  const parts = [
    formatProgramDescription(options.repo),
    '',
    `[size=120][b]Вышел релиз ${title}[/b][/size]`,
  ];

  const rawBody = String(release.body || '').trim();
  const isOnlyCompare = /^\*\*Full Changelog\*\*:/.test(rawBody) && !rawBody.includes('\n');
  const effectiveBody = !rawBody || isOnlyCompare ? readChangelogSection(release.tag_name) || rawBody : rawBody;

  const bodyBb = markdownToPhpBbCode(effectiveBody);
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

export function formatAnnouncementPost(release, headerUrl) {
  const title = release.name || release.tag_name || 'Новый релиз';
  const parts = [`[size=110][b]Вышел релиз ${title}[/b][/size]`];
  if (headerUrl) {
    parts.push('', `Описание и ссылки для скачивания — [url=${headerUrl}]в шапке темы[/url].`);
  } else if (release.html_url) {
    parts.push('', `[url=${release.html_url}]Страница релиза на GitHub[/url]`);
  }
  return {
    subject: title,
    message: parts.join('\n'),
  };
}

function getTopicFirstPageUrl(targetUrl) {
  const u = new URL(targetUrl);
  u.searchParams.delete('start');
  u.hash = '';
  return u.toString();
}

async function submitPhpBbPost(page, { subject, message, fillSubject = true }) {
  await assertNoCaptcha(page, 'posting');

  if (fillSubject) {
    const subjectInput = page.locator('input[name="subject"]');
    if ((await subjectInput.count()) && (await subjectInput.isVisible())) {
      const currentSubject = (await subjectInput.inputValue()).trim();
      if (!currentSubject) {
        await subjectInput.fill(subject);
      }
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
    for (let attempt = 1; attempt <= 2; attempt++) {
      console.log(`[forum] Opening login page ${LOGIN_URL} (attempt ${attempt})...`);
      await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await assertNoCaptcha(page, 'login');

      await page.fill('input[name="username"]', username);
      await page.fill('input[name="password"]', password);
      const autoLogin = page.locator('input[name="autologin"]');
      if (await autoLogin.count()) {
        await autoLogin.check().catch(() => {});
      }

      // phpBB отклоняет слишком быструю отправку формы (creation_time)
      await page.waitForTimeout(3000);

      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
        page.click('input[type="submit"][name="login"]'),
      ]);

      const loginError = await page.locator('.error').first().textContent().catch(() => null);
      if (loginError && loginError.trim()) {
        if (attempt < 2 && /Ошибка отправки формы/i.test(loginError)) {
          console.warn(`[forum] Login form token rejected, retrying: ${loginError.trim()}`);
          continue;
        }
        throw new Error(`Forum login failed: ${loginError.trim()}`);
      }
      break;
    }

    const loggedIn = (await page.locator('a[href*="mode=logout"]').count()) > 0;
    if (!loggedIn) {
      throw new Error('Forum login did not establish an authenticated session.');
    }
    console.log('[forum] Authenticated successfully.');

    if (targetUrl.includes('viewtopic.php')) {
      const firstPageUrl = getTopicFirstPageUrl(targetUrl);
      console.log(`[forum] Navigating to topic header ${firstPageUrl}...`);
      await page.goto(firstPageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });

      const editFirstLink = page.locator('a[href*="posting.php?mode=edit"]').first();
      if (!(await editFirstLink.count())) {
        throw new Error(`Could not find edit button for the first post on ${page.url()}`);
      }

      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
        editFirstLink.click(),
      ]);

      await submitPhpBbPost(page, { subject, message, fillSubject: false });

      const headerUrl = page.url();
      console.log(`[forum] Updated first post (header): ${headerUrl}`);

      const replyLink = page.locator('a[href*="posting.php?mode=reply"]').first();
      if (!(await replyLink.count())) {
        throw new Error(`Could not find reply link on ${page.url()}`);
      }

      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
        replyLink.click(),
      ]);

      const announcement = formatAnnouncementPost(release, headerUrl);
      await submitPhpBbPost(page, { subject: announcement.subject, message: announcement.message, fillSubject: true });
      console.log(`[forum] Published release announcement reply: ${page.url()}`);
    } else if (targetUrl.includes('viewforum.php')) {
      console.log(`[forum] Navigating to forum ${targetUrl}...`);
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const postLink = page.locator('a[href*="posting.php?mode=post"]').first();
      if (!(await postLink.count())) {
        throw new Error(`Could not find new-topic link on ${page.url()}`);
      }
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 30000 }),
        postLink.click(),
      ]);
      await submitPhpBbPost(page, { subject, message, fillSubject: true });
      console.log(`[forum] Published release topic: ${page.url()}`);
    } else {
      throw new Error(`Unsupported FORUM_TARGET_URL: ${targetUrl}`);
    }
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
