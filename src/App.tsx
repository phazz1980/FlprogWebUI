import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useEditorStore } from './store';
import { encodeUtf16LeWithBom, generateArduinoCode } from './generator';
import { Panel } from './crab';
import './App.css';

/** Подключаемый редактор CrabDashbord (папка public/crablogic, git-подмодуль). */
const EDITOR_URL = `${process.env.PUBLIC_URL || ''}/crablogic/index.html?adapter=none`;

function App() {
  const { panel, setPanel } = useEditorStore();

  const [showCode, setShowCode] = useState(false);
  const [copyToastVisible, setCopyToastVisible] = useState(false);
  const [editorMissing, setEditorMissing] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<any>(null);

  // Встраиваем редактор CrabDashbord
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
    return () => {
      host.destroy();
      hostRef.current = null;
    };
  }, [setPanel]);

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

  /** Свежая панель прямо из редактора (на случай, если последнее сообщение ещё не дошло). */
  const currentPanel = (): Panel | null => {
    try {
      const api = (hostRef.current?.iframe?.contentWindow as any)?.CrabDash;
      const fresh = api?.getPanel?.();
      if (fresh) return fresh as Panel;
    } catch {
      // другой origin или редактор ещё не загружен
    }
    return useEditorStore.getState().panel;
  };

  const handleGenerateCode = () => {
    const stamp = getCreationStamp();
    const baseName = `Flprog_WebUI_${stamp}`;
    const code = generateArduinoCode(currentPanel());
    const blob = new Blob([code], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}.ino`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleGenerateUbiBlock = () => {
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
      const inoCode = generateArduinoCode(currentPanel());
      const parsed = parserApi.parseArduinoCode(inoCode);
      const setupCode = parserApi.extractFunctionBody(inoCode, 'setup');
      const loopCode = parserApi.extractFunctionBody(inoCode, 'loop');

      const xml = parserApi.createUbiXmlSixx(
        blockName,
        '',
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
      const blob = new Blob([bytes], { type: 'application/xml' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${blockName}.ubi`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error: any) {
      console.error('UBI generation error', error);
      alert(`Не удалось сформировать блок .ubi: ${error?.message || 'unknown error'}`);
    }
  };

  const code = useMemo(() => (showCode ? generateArduinoCode(currentPanel()) : ''), [showCode, panel]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="App app-root">
      <div className="canvas-container editor-pane">
        <div className="editor-toolbar">
          <button
            type="button"
            className="generate-code-btn"
            onClick={() => setShowCode(true)}
          >
            Generate Code
          </button>
        </div>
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
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.8)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000 }}>
          <div style={{ backgroundColor: 'white', width: '80%', height: '80%', borderRadius: '8px', display: 'flex', flexDirection: 'column', padding: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
              <h3>Code Preview</h3>
              <button onClick={() => setShowCode(false)}>Close</button>
            </div>
            <textarea readOnly value={code} style={{ flex: 1, fontFamily: 'monospace' }} />
            <div style={{ marginTop: '10px', display: 'flex', gap: '10px' }}>
              <button onClick={handleGenerateCode} style={{ padding: '10px', backgroundColor: '#3b82f6', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Download .ino</button>
              <button
                onClick={handleGenerateUbiBlock}
                style={{ padding: '10px', backgroundColor: '#f59e0b', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
              >
                Получить блок (.ubi)
              </button>
              <button
                onClick={() => {
                  if (navigator.clipboard?.writeText) {
                    navigator.clipboard.writeText(code).then(() => {
                      setCopyToastVisible(true);
                      window.setTimeout(() => setCopyToastVisible(false), 2000);
                    }).catch(() => {
                      fallbackCopy(code);
                    });
                  } else {
                    fallbackCopy(code);
                  }
                }}
                style={{ padding: '10px', backgroundColor: '#10b981', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
              >
                Copy
              </button>
            </div>
          </div>
        </div>
      )}
      {copyToastVisible && <div className="toast toast-success">Code copied to clipboard</div>}
    </div>
  );
}

export default App;
