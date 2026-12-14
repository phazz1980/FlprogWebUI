import test from 'node:test';
import assert from 'node:assert/strict';
import { formatForumPost, formatProgramDescription } from './post-release-to-forum.mjs';

test('formatProgramDescription injects repository into screenshot URLs', () => {
  const desc = formatProgramDescription('custom/repo');
  assert.match(desc, /\[size=130\]\[b\]FlprogWebUI\[\/b\]\[\/size\]/);
  assert.match(desc, /https:\/\/raw\.githubusercontent\.com\/custom\/repo\/master\/docs\/screenshots\/editor\.png/);
  assert.match(desc, /https:\/\/raw\.githubusercontent\.com\/custom\/repo\/master\/docs\/screenshots\/preview\.png/);
});

test('formatForumPost places description and screenshots before release changelog and links', () => {
  const { subject, message } = formatForumPost(
    {
      name: 'v0.1.3',
      tag_name: 'v0.1.3',
      body: '### Изменения\n- Добавлена справка',
      assets: [
        {
          name: 'FlprogWebUI.exe',
          size: 10 * 1024 * 1024,
          browser_download_url: 'https://github.com/phazz1980/FlprogWebUI/releases/download/v0.1.3/FlprogWebUI.exe',
        },
      ],
      html_url: 'https://github.com/phazz1980/FlprogWebUI/releases/tag/v0.1.3',
    },
    { repo: 'phazz1980/FlprogWebUI' },
  );

  assert.equal(subject, 'v0.1.3');

  const descIdx = message.indexOf('[size=130][b]FlprogWebUI[/b][/size]');
  const img1Idx = message.indexOf(
    '[img]https://raw.githubusercontent.com/phazz1980/FlprogWebUI/master/docs/screenshots/editor.png[/img]',
  );
  const img2Idx = message.indexOf(
    '[img]https://raw.githubusercontent.com/phazz1980/FlprogWebUI/master/docs/screenshots/preview.png[/img]',
  );
  const relIdx = message.indexOf('[size=120][b]Вышел релиз v0.1.3[/b][/size]');
  const bodyIdx = message.indexOf('[*]Добавлена справка');
  const dlIdx = message.indexOf('[b]Файлы для скачивания:[/b]');

  assert.ok(descIdx === 0);
  assert.ok(img1Idx > descIdx);
  assert.ok(img2Idx > img1Idx);
  assert.ok(relIdx > img2Idx);
  assert.ok(bodyIdx > relIdx);
  assert.ok(dlIdx > bodyIdx);
});

test('formatForumPost falls back to CHANGELOG.md when release body is empty or only Full Changelog', () => {
  for (const body of ['', '**Full Changelog**: https://github.com/phazz1980/FlprogWebUI/compare/v0.1.1...v0.1.2']) {
    const { message } = formatForumPost({
      name: 'v0.1.2',
      tag_name: 'v0.1.2',
      body,
    });
    const relIdx = message.indexOf('[size=120][b]Вышел релиз v0.1.2[/b][/size]');
    const changelogIdx = message.indexOf('Портативная офлайн-сборка FlprogWebUI v0.1.2');
    assert.ok(relIdx > 0);
    assert.ok(changelogIdx > relIdx);
  }
});
