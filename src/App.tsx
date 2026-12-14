import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from './store';
import { encodeUtf16LeWithBom, generateArduinoCode, generateUbiDescription, MqttConfig } from './generator';
import { Panel } from './crab';
import { buildAssembledPreviewHtml } from './assembledPreview';
import { APP_VERSION } from './version';
import './App.css';

/** Подключаемый редактор CrabDashbord (папка public/crablogic, git-подмодуль). */
const EDITOR_URL = `${process.env.PUBLIC_URL || ''}/crablogic/index.html?adapter=none`;

function createCodeIcon(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  ['M16 18l6-6-6-6', 'M8 6l-6 6 6 6'].forEach((d) => {
    const p = doc.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  });
  return svg;
}

function createHelpIcon(doc: Document): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const circle = doc.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '12');
  circle.setAttribute('cy', '12');
  circle.setAttribute('r', '9');
  svg.appendChild(circle);
  ['M9.5 9.5a2.6 2.6 0 0 1 5 1c0 1.6-2.5 2-2.5 3.5', 'M12 17.5h.01'].forEach((d) => {
    const p = doc.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  });
  return svg;
}

function App() {
  const { panel, setPanel } = useEditorStore();

  const [showCode, setShowCode] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [nativeToolbarMounted, setNativeToolbarMounted] = useState(false);
  const [copyToastVisible, setCopyToastVisible] = useState(false);
  const [editorMissing, setEditorMissing] = useState(false);
  const [mqtt, setMqtt] = useState<MqttConfig>(() => {
    try {
      const saved = localStorage.getItem('flprog_webui_mqtt');
      if (saved) return JSON.parse(saved) as MqttConfig;
    } catch {
      // ignore invalid storage
    }
    return {
      enabled: false,
      host: '',
      port: 1883,
      username: '',
      password: '',
      prefix: 'flprog/webui',
      deviceId: 'esp_webui_1',
    };
  });

  useEffect(() => {
    try {
      localStorage.setItem('flprog_webui_mqtt', JSON.stringify(mqtt));
    } catch {
      // ignore storage errors
    }
  }, [mqtt]);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<any>(null);
  const previewBlobUrlRef = useRef<string | null>(null);
  const previewOpenedRef = useRef(false);
  const mqttRef = useRef<MqttConfig>(mqtt);
  mqttRef.current = mqtt;

  /** Свежая панель прямо из редактора (на случай, если последнее сообщение ещё не дошло). */
  const currentPanel = useCallback((): Panel | null => {
    try {
      const api = (hostRef.current?.iframe?.contentWindow as any)?.CrabDash;
      const fresh = api?.getPanel?.();
      if (fresh) return fresh as Panel;
    } catch {
      // другой origin или редактор ещё не загружен
    }
    return useEditorStore.getState().panel;
  }, []);

  const openBlobPreviewTab = useCallback((html: string) => {
    const targetWin = hostRef.current?.iframe?.contentWindow || window;
    const targetDoc = targetWin.document || document;
    if (previewBlobUrlRef.current) {
      URL.revokeObjectURL(previewBlobUrlRef.current);
      previewBlobUrlRef.current = null;
    }
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    previewBlobUrlRef.current = url;
    const popup = targetWin.open(url, '_blank');
    if (!popup) {
      const a = targetDoc.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      targetDoc.body.appendChild(a);
      a.click();
      targetDoc.body.removeChild(a);
    }
  }, []);

  const openExternalPreview = useCallback(() => {
    previewOpenedRef.current = true;
    const html = buildAssembledPreviewHtml(currentPanel() ?? useEditorStore.getState().panel);
    const tauriInvoke =
      (window as any).__TAURI__?.core?.invoke ?? (window as any).__TAURI_INTERNALS__?.invoke;

    if (typeof tauriInvoke === 'function') {
      void Promise.resolve(tauriInvoke('open_preview_in_browser', { html })).catch((err) => {
        console.error('Failed to open preview in external browser via Tauri', err);
        openBlobPreviewTab(html);
      });
      return;
    }

    openBlobPreviewTab(html);
  }, [currentPanel, openBlobPreviewTab]);

  useEffect(() => {
    if (!previewOpenedRef.current) return;
    const timer = window.setTimeout(() => {
      const html = buildAssembledPreviewHtml(currentPanel() ?? panel);
      const tauriInvoke =
        (window as any).__TAURI__?.core?.invoke ?? (window as any).__TAURI_INTERNALS__?.invoke;
      if (typeof tauriInvoke === 'function') {
        void Promise.resolve(tauriInvoke('update_preview_html', { html })).catch(() => {});
      } else if (typeof BroadcastChannel === 'function') {
        const ch = new BroadcastChannel('flprog-webui-preview');
        ch.postMessage({ type: 'preview-html', html });
        ch.close();
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [panel, currentPanel]);

  useEffect(() => {
    if (!showHelp) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowHelp(false);
    };
    window.addEventListener('keydown', onKeyDown);
    let iframeWin: Window | null = null;
    try {
      iframeWin = hostRef.current?.iframe?.contentWindow ?? null;
      iframeWin?.addEventListener('keydown', onKeyDown);
    } catch {
      // ignore cross-origin iframe
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      try {
        iframeWin?.removeEventListener('keydown', onKeyDown);
      } catch {
        // ignore cross-origin iframe
      }
    };
  }, [showHelp]);

  useEffect(() => {
    return () => {
      if (previewBlobUrlRef.current) {
        URL.revokeObjectURL(previewBlobUrlRef.current);
        previewBlobUrlRef.current = null;
      }
    };
  }, []);

  // Встраиваем редактор CrabDashbord и подключаем кнопку генерации кода + внешний предпросмотр
  useEffect(() => {
    const api = (window as any).CrabDashHost;
    const container = containerRef.current;
    if (!api || !container) {
      setEditorMissing(true);
      return;
    }
    setEditorMissing(false);
    const host = api.mount(container, {
      url: EDITOR_URL,
      embed: false,
      onReady: (info: { panel?: Panel }) => setPanel(info.panel ?? null),
      onChange: (p: Panel) => setPanel(p),
    });
    hostRef.current = host;

    const iframe: HTMLIFrameElement = host.iframe;
    let disposed = false;

    const bindFlprogControls = () => {
      if (disposed) return;
      let doc: Document | null = null;
      try {
        doc = iframe.contentDocument;
      } catch {
        setNativeToolbarMounted(false);
        return;
      }
      if (!doc || !doc.head || !doc.body) {
        setNativeToolbarMounted(false);
        return;
      }

      // Перенаправляем #bPreview на открытие собранного интерфейса во внешнем браузере
      const nativePreviewBtn = doc.getElementById('bPreview');
      if (nativePreviewBtn && !nativePreviewBtn.dataset.flprogBound) {
        nativePreviewBtn.dataset.flprogBound = '1';
        nativePreviewBtn.title = 'Открыть собранный веб-интерфейс во внешнем браузере';
        nativePreviewBtn.addEventListener(
          'click',
          (e) => {
            e.preventDefault();
            e.stopImmediatePropagation();
            openExternalPreview();
          },
          true,
        );
      }

      // Встраиваем нативную кнопку «Код (.ino / .ubi)» в штатный слот .ed-tab-actions CrabDashbord
      const tabActions = doc.getElementById('tabActions');
      if (!tabActions) {
        setNativeToolbarMounted(false);
        return;
      }

      if (!doc.getElementById('flprogCodeStyle')) {
        const styleEl = doc.createElement('style');
        styleEl.id = 'flprogCodeStyle';
        styleEl.textContent = `
          .flprog-code-btn {
            display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 11px;
            border-radius: 7px; border: 1px solid var(--e-accent); background: var(--e-accent);
            color: #ffffff; font-size: 12.5px; font-weight: 600; cursor: pointer; white-space: nowrap;
            transition: background-color .12s, border-color .12s;
          }
          .flprog-code-btn:hover { background: #1e40af; border-color: #1e40af; }
          .flprog-help-btn {
            display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 10px;
            border-radius: 7px; border: 1px solid var(--e-line, #d3dce8); background: var(--e-surface, #ffffff);
            color: var(--e-text, #1e293b); font-size: 12.5px; font-weight: 500; cursor: pointer; white-space: nowrap;
            transition: background-color .12s, border-color .12s, color .12s;
          }
          .flprog-help-btn:hover { background: var(--e-card, #eef3fb); border-color: var(--e-accent, #1d4ed8); color: var(--e-accent, #1d4ed8); }
          .flprog-ver-badge {
            display: inline-flex; align-items: center; height: 28px; padding: 0 6px;
            font-size: 11.5px; font-weight: 600; color: var(--e-muted, #64748b); white-space: nowrap;
          }
        `;
        doc.head.appendChild(styleEl);
      }

      const toggleRight = doc.getElementById('bToggleRight');
      const insertBeforeRight = (el: HTMLElement) => {
        if (toggleRight && toggleRight.parentElement === tabActions) {
          tabActions.insertBefore(el, toggleRight);
        } else {
          tabActions.appendChild(el);
        }
      };

      if (!doc.getElementById('flprogCodeBtn')) {
        const codeBtn = doc.createElement('button');
        codeBtn.type = 'button';
        codeBtn.id = 'flprogCodeBtn';
        codeBtn.className = 'flprog-code-btn';
        codeBtn.title = 'Сгенерировать скетч .ino или блок FLProg .ubi по текущей панели';
        codeBtn.appendChild(createCodeIcon(doc));
        codeBtn.appendChild(doc.createTextNode('Код (.ino / .ubi)'));
        codeBtn.addEventListener('click', () => setShowCode(true));
        insertBeforeRight(codeBtn);
      }

      if (!doc.getElementById('flprogHelpBtn')) {
        const helpBtn = doc.createElement('button');
        helpBtn.type = 'button';
        helpBtn.id = 'flprogHelpBtn';
        helpBtn.className = 'flprog-help-btn';
        helpBtn.title = 'Справка по работе с FlprogWebUI';
        helpBtn.appendChild(createHelpIcon(doc));
        helpBtn.appendChild(doc.createTextNode('Справка'));
        helpBtn.addEventListener('click', () => setShowHelp(true));
        insertBeforeRight(helpBtn);
      }

      if (!doc.getElementById('flprogVersionBadge')) {
        const verEl = doc.createElement('span');
        verEl.id = 'flprogVersionBadge';
        verEl.className = 'flprog-ver-badge';
        verEl.textContent = `v${APP_VERSION}`;
        insertBeforeRight(verEl);
      }

      // Встраиваем секцию опционального MQTT в левую панель редактора (.ed-left-body)
      const leftBody = doc.querySelector('.ed-left-body');
      if (leftBody && !doc.getElementById('flprogMqttCard')) {
        const d = doc;
        const cur = mqttRef.current;
        const details = d.createElement('details');
        details.id = 'flprogMqttCard';
        details.className = 'ed-card';
        details.open = Boolean(cur.enabled);

        const summary = d.createElement('summary');
        summary.className = 'ed-card-h';
        const sumSpan = d.createElement('span');
        sumSpan.textContent = 'MQTT (удалённый доступ)';
        summary.appendChild(sumSpan);
        details.appendChild(summary);

        const body = d.createElement('div');
        body.className = 'ed-card-b';

        const swLabel = d.createElement('label');
        swLabel.className = 'ed-swfield';
        const swText = d.createElement('span');
        swText.className = 'ed-fl';
        swText.textContent = 'Включить MQTT';
        const swIn = d.createElement('input');
        swIn.type = 'checkbox';
        swIn.id = 'flprogMqttEnabled';
        swIn.className = 'ed-swin';
        swIn.checked = Boolean(cur.enabled);
        const swTrack = d.createElement('span');
        swTrack.className = 'ed-sw';
        swLabel.append(swText, swIn, swTrack);
        body.appendChild(swLabel);

        const fieldsWrap = d.createElement('div');
        fieldsWrap.id = 'flprogMqttFields';
        fieldsWrap.style.display = cur.enabled ? 'flex' : 'none';
        fieldsWrap.style.flexDirection = 'column';
        fieldsWrap.style.gap = '6px';

        const addField = (
          id: string,
          label: string,
          type: string,
          value: string,
          placeholder: string,
          onInput: (val: string) => void,
        ) => {
          const fl = d.createElement('label');
          fl.className = 'ed-f';
          const sp = d.createElement('span');
          sp.className = 'ed-fl';
          sp.textContent = label;
          const inp = d.createElement('input');
          inp.id = id;
          inp.type = type;
          inp.value = value;
          inp.placeholder = placeholder;
          inp.autocomplete = 'off';
          if (type === 'number') {
            inp.min = '1';
            inp.max = '65535';
          }
          inp.addEventListener('input', () => onInput(inp.value));
          fl.append(sp, inp);
          fieldsWrap.appendChild(fl);
        };

        addField('flprogMqttHost', 'Брокер', 'text', cur.host || '', 'broker.hivemq.com или IP', (val) =>
          setMqtt((m) => ({ ...m, host: val })),
        );
        addField('flprogMqttPort', 'Порт', 'number', String(cur.port || 1883), '1883', (val) =>
          setMqtt((m) => ({ ...m, port: Number(val) || 1883 })),
        );
        addField('flprogMqttDeviceId', 'Device ID', 'text', cur.deviceId || '', 'esp_webui_1', (val) =>
          setMqtt((m) => ({ ...m, deviceId: val })),
        );
        addField('flprogMqttPrefix', 'Префикс', 'text', cur.prefix || '', 'flprog/webui', (val) =>
          setMqtt((m) => ({ ...m, prefix: val })),
        );
        addField('flprogMqttUser', 'Логин', 'text', cur.username || '', 'необязательно', (val) =>
          setMqtt((m) => ({ ...m, username: val })),
        );
        addField('flprogMqttPass', 'Пароль', 'password', cur.password || '', 'необязательно', (val) =>
          setMqtt((m) => ({ ...m, password: val })),
        );

        swIn.addEventListener('change', () => {
          const checked = swIn.checked;
          fieldsWrap.style.display = checked ? 'flex' : 'none';
          if (checked) details.open = true;
          setMqtt((m) => ({ ...m, enabled: checked }));
        });

        body.appendChild(fieldsWrap);
        details.appendChild(body);

        const firstCard = leftBody.querySelector('details.ed-card');
        if (firstCard && firstCard.nextSibling) {
          leftBody.insertBefore(details, firstCard.nextSibling);
        } else {
          leftBody.appendChild(details);
        }
      }

      setNativeToolbarMounted(true);
    };

    iframe.addEventListener('load', bindFlprogControls);
    if (iframe.contentDocument?.readyState === 'complete') {
      bindFlprogControls();
    }

    return () => {
      disposed = true;
      iframe.removeEventListener('load', bindFlprogControls);
      host.destroy();
      hostRef.current = null;
      setNativeToolbarMounted(false);
    };
  }, [setPanel, openExternalPreview]);

  const fallbackCopy = (text: string) => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
      if (document.execCommand('copy')) {
        setCopyToastVisible(true);
        window.setTimeout(() => setCopyToastVisible(false), 2000);
      } else {
        alert('Скопируйте код вручную (Ctrl+C после выделения).');
      }
    } finally {
      document.body.removeChild(ta);
    }
  };

  const getCreationStamp = () => {
    const now = new Date();
    const yy = String(now.getFullYear()).slice(-2);
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const hh = String(now.getHours()).padStart(2, '0');
    const mi = String(now.getMinutes()).padStart(2, '0');
    return `${yy}${mm}${dd}_${hh}${mi}`;
  };

  const saveGeneratedFile = useCallback(
    async (filename: string, data: string | Uint8Array, mimeType: string) => {
      const tauriInvoke =
        (window as any).__TAURI__?.core?.invoke ?? (window as any).__TAURI_INTERNALS__?.invoke;

      if (typeof tauriInvoke === 'function') {
        const bytes =
          typeof data === 'string' ? Array.from(new TextEncoder().encode(data)) : Array.from(data);
        await tauriInvoke('save_file', { filename, bytes });
        return;
      }

      const blobPart: BlobPart =
        typeof data === 'string'
          ? data
          : (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
      const blob = new Blob([blobPart], { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
    [],
  );

  const handleGenerateCode = async () => {
    try {
      const stamp = getCreationStamp();
      const baseName = `Flprog_WebUI_${stamp}`;
      const code = generateArduinoCode(currentPanel(), { mqtt });
      await saveGeneratedFile(`${baseName}.ino`, code, 'text/plain;charset=utf-8');
    } catch (error: any) {
      console.error('INO save error', error);
      alert(`Не удалось сохранить файл .ino: ${error?.message || 'unknown error'}`);
    }
  };

  const handleGenerateUbiBlock = async () => {
    const parserApi = window as any;
    if (
      typeof parserApi.parseArduinoCode !== 'function' ||
      typeof parserApi.extractFunctionBody !== 'function' ||
      typeof parserApi.createUbiXmlSixx !== 'function'
    ) {
      alert('Parser scripts are not loaded yet. Please reload the page and try again.');
      return;
    }

    try {
      const stamp = getCreationStamp();
      const blockName = `Flprog_WebUI_${stamp}`;
      const panelSnapshot = currentPanel();
      const inoCode = generateArduinoCode(panelSnapshot, { mqtt });
      const description = generateUbiDescription(panelSnapshot, { mqtt });
      const parsed = parserApi.parseArduinoCode(inoCode);
      const setupCode = parserApi.extractFunctionBody(inoCode, 'setup');
      const loopCode = parserApi.extractFunctionBody(inoCode, 'loop');

      const xml = parserApi.createUbiXmlSixx(
        blockName,
        description,
        parsed.variables || {},
        parsed.functions || {},
        parsed.global_includes || [],
        parsed.defines || [],
        parsed.extra_declarations || [],
        parsed.static_declarations || [],
        setupCode || '',
        loopCode || '',
        Boolean(parsed.enable_input_by_marker),
        parsed.block_name_by_marker || blockName,
        Boolean(parsed.not_can_many_use_by_marker),
      );

      const bytes = encodeUtf16LeWithBom(xml);
      await saveGeneratedFile(`${blockName}.ubi`, bytes, 'application/xml');
    } catch (error: any) {
      console.error('UBI generation error', error);
      alert(`Не удалось сформировать блок .ubi: ${error?.message || 'unknown error'}`);
    }
  };

  const code = useMemo(() => {
    if (!showCode) return '';
    return generateArduinoCode(currentPanel() ?? panel, { mqtt });
  }, [showCode, panel, currentPanel, mqtt]);

  return (
    <div className="App app-root">
      <div className="canvas-container editor-pane">
        {!nativeToolbarMounted && (
          <div className="editor-toolbar">
            <button
              type="button"
              className="generate-code-btn"
              onClick={() => setShowCode(true)}
              title="Сгенерировать скетч .ino или блок FLProg .ubi"
            >
              Код (.ino / .ubi)
            </button>
            <button
              type="button"
              className="help-toolbar-btn"
              onClick={() => setShowHelp(true)}
              title="Справка по работе с FlprogWebUI"
            >
              Справка
            </button>
          </div>
        )}
        <div className="editor-frame" ref={containerRef}>
          {editorMissing && (
            <div className="editor-missing">
              Редактор CrabDashbord не найден. Выполните в папке проекта:
              <code>git submodule update --init</code>
              и перезапустите приложение.
            </div>
          )}
        </div>
      </div>

      {showCode && (
        <div className="code-modal-backdrop" role="dialog" aria-label="Код прошивки">
          <div className="code-modal">
            <div className="code-modal-head">
              <h3>Код прошивки (.ino / .ubi) · v{APP_VERSION}</h3>
              <button type="button" className="code-modal-close" onClick={() => setShowCode(false)}>
                Закрыть
              </button>
            </div>
            <textarea readOnly value={code} className="code-modal-textarea" />
            <div className="code-modal-actions">
              <button type="button" onClick={handleGenerateCode} className="code-btn code-btn-ino">
                Скачать .ino
              </button>
              <button type="button" onClick={handleGenerateUbiBlock} className="code-btn code-btn-ubi">
                Получить блок (.ubi)
              </button>
              <button
                type="button"
                onClick={() => {
                  if (navigator.clipboard?.writeText) {
                    navigator.clipboard
                      .writeText(code)
                      .then(() => {
                        setCopyToastVisible(true);
                        window.setTimeout(() => setCopyToastVisible(false), 2000);
                      })
                      .catch(() => {
                        fallbackCopy(code);
                      });
                  } else {
                    fallbackCopy(code);
                  }
                }}
                className="code-btn code-btn-copy"
              >
                Копировать
              </button>
            </div>
          </div>
        </div>
      )}
      {showHelp && (
        <div
          className="code-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Справка FlprogWebUI"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowHelp(false);
          }}
        >
          <div className="code-modal help-modal">
            <div className="code-modal-head">
              <h3>Справка FlprogWebUI · v{APP_VERSION}</h3>
              <button type="button" className="code-modal-close" onClick={() => setShowHelp(false)}>
                Закрыть
              </button>
            </div>
            <div className="help-modal-body">
              <section>
                <h4>О программе</h4>
                <p>
                  Визуальный редактор веб-интерфейсов для ESP8266 и ESP32 в FLProg. Генерирует скетч <code>.ino</code>{' '}
                  и готовый пользовательский блок <code>.ubi</code>; веб-страница сжимается в <code>gzip</code>,
                  хранится во Flash-памяти контроллера (<code>PROGMEM</code>) и работает в локальной сети без
                  интернета.
                </p>
              </section>
              <section>
                <h4>Порядок работы</h4>
                <ol>
                  <li>Соберите панель: добавляйте страницы, карточки и виджеты из правой панели (или через ПКМ на холсте).</li>
                  <li>Настройте виджеты и теги в левой панели — теги создаются и удаляются вместе с привязанными виджетами.</li>
                  <li>
                    Проверьте панель через кнопку предпросмотра (↗) — интерфейс откроется в браузере с живой
                    симуляцией и будет обновляться при правках.
                  </li>
                  <li>
                    Нажмите <strong>«Код (.ino / .ubi)»</strong> → <strong>«Получить блок (.ubi)»</strong> и
                    импортируйте блок в FLProg (или сохраните скетч <code>.ino</code>).
                  </li>
                  <li>Подключите входы/выходы блока в проекте FLProg, прошейте контроллер и откройте его IP в браузере.</li>
                </ol>
              </section>
              <section>
                <h4>Теги и входы/выходы блока</h4>
                <ul>
                  <li>
                    Только чтение (датчики, индикаторы, графики) — один вход блока <code>&lt;имя&gt;</code> (<code>{'// in'}</code>).
                  </li>
                  <li>
                    Запись с обратной связью (переключатели, слайдеры, уставки, кнопки) — пара{' '}
                    <code>&lt;имя&gt;_out</code> (команда с веб-страницы) и <code>&lt;имя&gt;_in</code>{' '}
                    (фактическое значение с контроллера).
                  </li>
                  <li>
                    Режим «Только выход» — один выход <code>&lt;имя&gt;</code> (<code>{'// out'}</code>), без обратной связи.
                  </li>
                  <li>
                    В настройках «Веб-страница» можно выбрать теги для звукового сигнала (<code>soundTag</code>) и
                    всплывающих уведомлений (<code>notifyTag</code>).
                  </li>
                </ul>
              </section>
              <section>
                <h4>MQTT и клиентское приложение</h4>
                <ul>
                  <li>
                    В левой панели включите <strong>«MQTT (удалённый доступ)»</strong> и задайте брокер, порт,{' '}
                    <code>Device ID</code> и префикс (по умолчанию <code>flprog/webui</code>).
                  </li>
                  <li>
                    Для работы MQTT в прошивке нужна библиотека <code>PubSubClient</code> (для встроенного HTTP-сервера
                    используется <code>Flprog_Ethernet</code>).
                  </li>
                  <li>
                    Топики: <code>&lt;префикс&gt;/&lt;deviceId&gt;/config</code>, <code>/state</code>, <code>/set</code>,{' '}
                    <code>/sync</code>, <code>/status</code>.
                  </li>
                  <li>Клиент-пульт для Windows и Android подключается как локально по IP, так и удалённо через MQTT.</li>
                </ul>
              </section>
              <section>
                <h4>HTTP-адреса контроллера</h4>
                <p>
                  <code>/</code> — веб-интерфейс, <code>/config</code> — JSON панели, <code>/state</code> — текущие
                  значения тегов, <code>/set?var=&lt;имя&gt;&amp;value=&lt;значение&gt;</code> — запись тега,{' '}
                  <code>/ping</code> — проверка доступности.
                </p>
              </section>
            </div>
          </div>
        </div>
      )}
      {copyToastVisible && <div className="toast toast-success">Код скопирован в буфер обмена</div>}
    </div>
  );
}

export default App;
