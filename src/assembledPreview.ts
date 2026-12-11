import { Panel, tagVars } from './crab';
import { WEBUI_HTML } from './webuiHtml';

/**
 * Собирает HTML-документ предпросмотра из актуального WEBUI_HTML (прошивочного веб-интерфейса),
 * подставляя локальные обработчики /config, /state и /set поверх текущей модели панели.
 */
export function buildAssembledPreviewHtml(panel: Panel | null | undefined): string {
  const safePanel: Panel = panel ?? { version: 1, title: 'Панель управления', pages: ['Главная'], tags: [], widgets: [] };
  const vars = tagVars(safePanel);

  const tagMap: Record<string, string> = {};
  const initialState: Record<string, string | number | boolean> = {
    sound_enabled: true,
    ui_message: '',
  };

  vars.forEach((v) => {
    tagMap[v.ident] = v.tag.name;
    if (v.tag.type === 'bool') {
      initialState[v.ident] = false;
    } else if (v.tag.type === 'number') {
      const min = typeof v.tag.min === 'number' && Number.isFinite(v.tag.min) ? v.tag.min : 0;
      const max = typeof v.tag.max === 'number' && Number.isFinite(v.tag.max) ? v.tag.max : null;
      initialState[v.ident] = max !== null && min > max ? max : min;
    } else {
      initialState[v.ident] = '';
    }
  });

  const typeMap: Record<string, string> = {};
  const simTags: Array<{ ident: string; type: string; writable: boolean; min: number; max: number }> = [];
  vars.forEach((v) => {
    typeMap[v.ident] = v.tag.type;
    const lo = typeof v.tag.min === 'number' && Number.isFinite(v.tag.min) ? v.tag.min : 0;
    const hi = typeof v.tag.max === 'number' && Number.isFinite(v.tag.max) ? v.tag.max : 100;
    simTags.push({
      ident: v.ident,
      type: v.tag.type,
      writable: v.writable,
      min: lo,
      max: hi > lo ? hi : lo + 100,
    });
    if (v.tag.type === 'number' && v.writable) {
      initialState[v.ident] = Math.round((lo + (hi > lo ? hi : lo + 100)) / 2);
    } else if (v.tag.type === 'string') {
      initialState[v.ident] = v.writable ? 'OK' : 'Норма';
    }
  });

  const escapeForScriptTag = (json: string) => json.replace(/<\//g, '<\\/');

  const shimScript = `<script>
(function () {
  var panelJson = ${escapeForScriptTag(JSON.stringify(safePanel))};
  var state = ${escapeForScriptTag(JSON.stringify(initialState))};
  var typeMap = ${escapeForScriptTag(JSON.stringify(typeMap))};
  var simTags = ${escapeForScriptTag(JSON.stringify(simTags))};
  var simT0 = Date.now();
  function tickSim() {
    var t = (Date.now() - simT0) / 1000;
    for (var i = 0; i < simTags.length; i++) {
      var st = simTags[i];
      if (st.writable) continue;
      if (st.type === 'bool') {
        if (Math.random() < 0.04) state[st.ident] = !state[st.ident];
      } else if (st.type === 'number') {
        var span = st.max - st.min;
        state[st.ident] = Number((st.min + span * (0.5 + 0.4 * Math.sin(t / (6 + i * 2.3) + i)) + (Math.random() - 0.5) * span * 0.01).toFixed(2));
      }
    }
  }
  tickSim();
  setInterval(tickSim, 500);
  window.__TAG_MAP__ = ${escapeForScriptTag(JSON.stringify(tagMap))};
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function (input, init) {
    var rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
    try {
      var parsed = new URL(rawUrl, 'http://localhost');
      var p = parsed.pathname;
      if (p === '/config') {
        return Promise.resolve(new Response(JSON.stringify(panelJson), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
      }
      if (p === '/state') {
        return Promise.resolve(new Response(JSON.stringify(state), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }));
      }
      if (p === '/set') {
        var name = parsed.searchParams.get('var') || '';
        var raw = parsed.searchParams.get('value') || '';
        var kind = typeMap[name];
        if (kind === 'bool') {
          state[name] = raw === '1' || raw.toLowerCase() === 'true';
        } else if (kind === 'number') {
          var num = Number(raw);
          if (Number.isFinite(num)) state[name] = num;
        } else if (name) {
          state[name] = raw;
        }
        return Promise.resolve(new Response('OK', { status: 200 }));
      }
    } catch (_) {}
    return origFetch ? origFetch(input, init) : Promise.reject(new Error('Offline preview'));
  };

  if (typeof BroadcastChannel === 'function') {
    var ch = new BroadcastChannel('flprog-webui-preview');
    ch.onmessage = function (ev) {
      if (ev && ev.data && ev.data.type === 'preview-html' && typeof ev.data.html === 'string') {
        ch.close();
        document.open();
        document.write(ev.data.html);
        document.close();
      }
    };
  }

  if (location.protocol === 'http:' && location.hostname === '127.0.0.1' && origFetch) {
    var knownVer = null;
    setInterval(function () {
      origFetch('/__preview_ver', { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.text() : null; })
        .then(function (v) {
          if (v == null) return;
          if (knownVer === null) { knownVer = v; return; }
          if (v !== knownVer) location.reload();
        })
        .catch(function () {});
    }, 700);
  }
})();
</script>`;

  if (WEBUI_HTML.includes('</head>')) {
    return WEBUI_HTML.replace('</head>', `${shimScript}</head>`);
  }
  return shimScript + WEBUI_HTML;
}
