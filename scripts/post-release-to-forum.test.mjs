import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fallbackAndroidRelease,
  formatForumPost,
  formatReleaseLabel,
  formatShortReply,
  normalizeTopicFirstPageUrl,
} from './post-release-to-forum.mjs';

const homepage = 'https://github.com/phazz1980/FlprogWebUI/releases/tag/v0.1.3';
const forumHeader = 'https://forum.flprog.ru/viewtopic.php?t=12#p34';

test('release label includes name and tag without duplicating a displayed tag', () => {
  assert.equal(formatReleaseLabel({ name: 'Flprog Web UI', tag_name: 'v0.1.3' }), 'Flprog Web UI (v0.1.3)');
  assert.equal(formatReleaseLabel({ name: 'Flprog Web UI v0.1.3', tag_name: 'v0.1.3' }), 'Flprog Web UI v0.1.3');
  assert.equal(formatReleaseLabel({ name: ' ', tag_name: ' v0.1.3 ' }), 'v0.1.3');
  assert.equal(formatReleaseLabel(), 'Новый релиз');
});

test('header post includes the release body, download, and GitHub link', () => {
  const { subject, message } = formatForumPost({
    name: 'Flprog Web UI',
    tag_name: 'v0.1.3',
    body: '### Изменения\n- Исправлен экспорт',
    assets: [{ name: 'FlprogWebUI.exe', browser_download_url: 'https://example.test/FlprogWebUI.exe' }],
    html_url: homepage,
  });
  assert.equal(subject, 'Flprog Web UI (v0.1.3)');
  assert.ok(message.startsWith('[size=120][b]Flprog Web UI (v0.1.3)[/b][/size]'));
  assert.ok(message.includes('[*]Исправлен экспорт'));
  assert.ok(message.includes('[url=https://example.test/FlprogWebUI.exe]FlprogWebUI.exe[/url]'));
  assert.ok(message.endsWith('[url=' + homepage + ']Страница релиза на GitHub[/url]'));
});

test('short reply points to the edited forum header, or to GitHub when unavailable', () => {
  const release = { tag_name: 'v0.1.3', html_url: homepage };
  assert.ok(formatShortReply(release, forumHeader).includes('[url=' + forumHeader + ']в шапке темы[/url]'));
  assert.ok(formatShortReply(release).includes('[url=' + homepage + ']на GitHub[/url]'));
});

test('topic header lookup removes pagination and session identifiers', () => {
  assert.equal(
    normalizeTopicFirstPageUrl('https://forum.flprog.ru/viewtopic.php?f=2&t=12&start=25&p=34&sid=secret#p34'),
    'https://forum.flprog.ru/viewtopic.php?f=2&t=12',
  );
});
test('Windows-only release retains previous stable Android APK, not a future or prerelease APK', () => {
  const apk = (tag, date, extra = {}) => ({
    tag_name: tag, published_at: date, ...extra,
    assets: [{ name: `${tag}-android.apk`, browser_download_url: `https://example.test/${tag}.apk`, state: 'uploaded' }],
  });
  const current = { tag_name: 'v0.2.0', published_at: '2026-12-23T00:00:00Z', assets: [{ name: 'Windows.exe', browser_download_url: 'https://example.test/Windows.exe' }] };
  const previous = apk('v0.1.2', '2026-12-11T00:00:00Z');
  const history = [apk('v0.3.0', '2026-12-24T00:00:00Z'), apk('v0.1.3-beta', '2026-12-22T00:00:00Z', { prerelease: true }), apk('v0.1.1', '2026-12-10T00:00:00Z'), previous];
  assert.equal(fallbackAndroidRelease(current, history), previous);
  const { message } = formatForumPost(current, previous);
  assert.ok(message.includes('https://example.test/v0.1.2.apk'));
  assert.ok(message.includes('v0.1.2, без обновления'));
  assert.ok(message.includes('https://example.test/Windows.exe'));
  const withApk = { ...current, assets: [...current.assets, ...apk('v0.2.0', current.published_at).assets] };
  assert.equal(fallbackAndroidRelease(withApk, history), null);
  assert.ok(!formatForumPost(withApk, previous).message.includes('https://example.test/v0.1.2.apk'));
});
