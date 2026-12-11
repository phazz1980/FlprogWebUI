import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const terser = require('terser');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const crabSrcDir = path.join(rootDir, 'public', 'crablogic', 'src');
const outFile = path.join(rootDir, 'src', 'webuiHtml.ts');

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([{}:;,>+~])\s*/g, '$1')
    .replace(/;}/g, '}')
    .trim();
}

function escapeNonAsciiToJsonUnicode(str) {
  return str.replace(/[\u007f-\uffff]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
}

async function main() {
  const coreCss = fs.readFileSync(path.join(crabSrcDir, 'core.css'), 'utf8');
  const coreJs = fs.readFileSync(path.join(crabSrcDir, 'core.js'), 'utf8');
  const widgetsJs = fs.readFileSync(path.join(crabSrcDir, 'widgets.js'), 'utf8');

  const extraCss = `
html,body{margin:0;min-height:100%;background:#f3f4f5}
body.dark{background:#1c2024}
#bar{position:fixed;right:8px;bottom:8px;font:12px system-ui,sans-serif;padding:4px 8px;border-radius:6px;background:#2a2f35;color:#fff;opacity:.85;max-width:80vw;z-index:30}
#bar.ok{background:#2f9e5b}
#bar.err{background:#d13b3b}
#msg{padding:24px;font:14px system-ui,sans-serif}
#toast{position:fixed;right:16px;bottom:44px;padding:14px 20px;min-width:220px;max-width:min(420px,90vw);border-radius:10px;background:#0f172a;color:#ffffff;border:2px solid #f59e0b;font:600 16px/1.4 system-ui,sans-serif;box-shadow:0 10px 28px rgba(0,0,0,.45);z-index:50;opacity:0;pointer-events:none;transition:opacity .2s}
#toast.show{opacity:1}
`;

  const bootJs = `
document.addEventListener('DOMContentLoaded', function () {
  var bar = document.getElementById('bar');
  var tagMap = window.__TAG_MAP__ || {};
  var revMap = {};
  function rebuildMap() {
    revMap = {};
    Object.keys(tagMap).forEach(function (ident) { revMap[tagMap[ident]] = ident; });
  }
  rebuildMap();
  function say(t, c) { bar.textContent = t; bar.className = c || ''; }
  say('Загрузка…', '');

  fetch('/config', { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(start)
    .catch(function (e) {
      document.getElementById('panel').innerHTML = '<div id="msg">Ошибка загрузки панели: ' + e.message + '</div>';
      say('Нет панели', 'err');
    });

  function start(json) {
    if (json && json.__tagMap) {
      tagMap = json.__tagMap;
      rebuildMap();
    }
    var model = CL.migrate(json);
    if (model.theme === 'dark') document.body.classList.add('dark');
    if (model.title) document.title = model.title;
    var panel = new CL.Panel(document.getElementById('panel'), model, { showHeader: true, writeHoldMs: 200 });
    var soundKey = model.soundTag || 'sound_enabled';
    var notifyKey = model.notifyTag || 'ui_message';
    var soundLoop = 0;
    var prevNotify = '';
    var audioCtx = null;
    var toastEl = document.createElement('div');
    toastEl.id = 'toast';
    document.body.appendChild(toastEl);
    var toastTimer = 0;

    function showToast(txt) {
      toastEl.textContent = txt;
      toastEl.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 4000);
    }

    function unlockAudio() {
      try {
        var Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) return;
        if (!audioCtx) audioCtx = new Ctor();
        if (audioCtx.state === 'suspended') audioCtx.resume();
      } catch (_) {}
    }
    ['pointerdown', 'keydown'].forEach(function (ev) {
      document.addEventListener(ev, unlockAudio, { once: true, passive: true });
    });

    function playBeep() {
      try {
        var Ctor = window.AudioContext || window.webkitAudioContext;
        if (!Ctor) return;
        if (!audioCtx) audioCtx = new Ctor();
        if (audioCtx.state === 'suspended') audioCtx.resume();
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var now = audioCtx.currentTime;
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.25, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now);
        osc.stop(now + 0.36);
      } catch (_) {}
    }

    function startBeepLoop() {
      if (soundLoop) return;
      playBeep();
      soundLoop = setInterval(playBeep, 1200);
    }

    function stopBeepLoop() {
      if (!soundLoop) return;
      clearInterval(soundLoop);
      soundLoop = 0;
    }

    panel.onWrite(function (d) {
      var ident = revMap[d.tag] || d.tag;
      var val = typeof d.value === 'boolean' ? (d.value ? '1' : '0') : String(d.value);
      fetch('/set?var=' + encodeURIComponent(ident) + '&value=' + encodeURIComponent(val), { cache: 'no-store' })
        .then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          poll();
        })
        .catch(function (e) { say('Ошибка записи: ' + e.message, 'err'); });
    });

    var busy = false;
    function poll() {
      if (busy) return;
      busy = true;
      fetch('/state', { cache: 'no-store' })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (st) {
          var mapped = {};
          Object.keys(st).forEach(function (k) {
            mapped[tagMap[k] || k] = st[k];
          });
          panel.update(mapped);
          if (Object.prototype.hasOwnProperty.call(mapped, soundKey)) {
            if (mapped[soundKey]) startBeepLoop();
            else stopBeepLoop();
          }
          if (Object.prototype.hasOwnProperty.call(mapped, notifyKey)) {
            var nVal = mapped[notifyKey] == null ? '' : String(mapped[notifyKey]);
            if (nVal && nVal !== prevNotify) showToast(nVal);
            prevNotify = nVal;
          }
          say('На связи', 'ok');
        })
        .catch(function () {
          stopBeepLoop();
          say('Нет связи', 'err');
        })
        .then(function () { busy = false; });
    }
    poll();
    setInterval(poll, 200);
  }
});
`;

  const minifiedCss = minifyCss(coreCss + '\n' + extraCss);
  const minResult = await terser.minify(coreJs + '\n' + widgetsJs + '\n' + bootJs, {
    compress: true,
    mangle: true,
    output: {
      ascii_only: true,
    },
  });

  if (!minResult.code) {
    throw new Error('Failed to minify CrabDashbord scripts');
  }

  const safeJs = minResult.code
    .replace(/<\/script>/gi, '<\\/script>')
    .replace(/\)rawliteral/g, ')\\u0072awliteral');
  const safeCss = escapeNonAsciiToJsonUnicode(minifiedCss)
    .replace(/<\/style>/gi, '<\\/style>')
    .replace(/\)rawliteral/g, ')raw\\literal');

  const html =
    '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>ESP32 Web UI</title>' +
    '<style>' + safeCss + '</style></head><body>' +
    '<div id="panel"></div><div id="bar">...</div>' +
    '<script>' + safeJs + '</script>' +
    '</body></html>';

  const gzBytes = zlib.gzipSync(Buffer.from(html, 'utf8'), { level: 9 });
  let gzCStr = '';
  for (let i = 0; i < gzBytes.length; i++) {
    const b = gzBytes[i];
    if (b === 0x5c) gzCStr += '\\\\';
    else if (b === 0x22) gzCStr += '\\"';
    else if (b === 0x3f) gzCStr += '\\?';
    else if (b >= 0x20 && b <= 0x7e) gzCStr += String.fromCharCode(b);
    else gzCStr += '\\' + b.toString(8).padStart(3, '0');
  }

  const tsContent =
    '// Auto-generated by scripts/build-webui.mjs. Do not edit manually.\n' +
    'export const WEBUI_HTML = ' + JSON.stringify(html) + ';\n' +
    'export const WEBUI_HTML_GZ = ' + JSON.stringify(gzCStr) + ';\n' +
    'export const WEBUI_HTML_GZ_LEN = ' + gzBytes.length + ';\n';

  fs.writeFileSync(outFile, tsContent, 'utf8');
  console.log(`[build-webui] Generated src/webuiHtml.ts (${html.length} bytes, gzip ${gzBytes.length} bytes)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
