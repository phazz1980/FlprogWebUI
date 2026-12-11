/** Модель панели CrabDashbord (CrabLogic Widgets) и связь «тег панели -> переменная МК». */

export interface PanelTag {
  name: string;
  type: 'number' | 'bool' | 'string';
  writable?: boolean;
  outputOnly?: boolean;
  min?: number;
  max?: number;
  /** Тип числовой переменной в МК (по умолчанию float). */
  cType?: 'int' | 'float';
}

export interface Panel {
  version?: number;
  title?: string;
  tags: PanelTag[];
  widgets: any[];
  soundTag?: string;
  notifyTag?: string;
  [key: string]: any;
}

export type CType = 'int' | 'float' | 'bool' | 'String';

export interface TagVar {
  tag: PanelTag;
  /** Безопасное имя для C++ и ключ в протоколе /state и /set. */
  ident: string;
  ctype: CType;
  writable: boolean;
  outputOnly: boolean;
}

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Имена, которые нельзя отдавать тегам (служебные переменные и функции прошивки). */
const RESERVED = [
  'ui_message', 'port', 'WebServer', 'config_json', 'index_html', 'setup', 'loop', 'varName', 'varVal', 'server',
  'handleRoot', 'handleConfig', 'handleSetVar', 'handleState', 'handlePing', 'handle404', 'printJsonStr',
  'Serial', 'int', 'float', 'bool', 'String', 'true', 'false',
];

export const sanitizeIdent = (name: string): string => {
  let s = String(name ?? '');
  s = Array.from(s)
    .map((ch) => {
      const lower = ch.toLowerCase();
      if (TRANSLIT[lower] !== undefined) return ch === lower ? TRANSLIT[lower] : TRANSLIT[lower].toUpperCase();
      return ch;
    })
    .join('');
  s = s.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  if (!s) s = 'tag';
  if (/^[0-9]/.test(s)) s = `t_${s}`;
  return s;
};

export const tagCType = (tag: PanelTag): CType => {
  if (tag.type === 'bool') return 'bool';
  if (tag.type === 'string') return 'String';
  return tag.cType === 'int' ? 'int' : 'float';
};

/** Слоты виджетов ввода (writable в манифесте CrabDashbord): виджет пишет в тег по этим ключам bind. */
const INPUT_SLOTS: Record<string, string[]> = {
  button: ['value'],
  switch: ['value'],
  slider: ['value'],
  setpoint: ['value'],
  text_input: ['value'],
  net: ['ssid', 'password', 'dhcp', 'ip'],
};

/** Тег без записи, привязанный только к входам виджетов ввода: такой виджет отключён, вход блока не нужен. */
const isDeadInputTag = (panel: Panel, name: string): boolean => {
  let asInput = false;
  for (const w of Array.isArray(panel.widgets) ? panel.widgets : []) {
    const bind = (w && w.bind) || {};
    const slots = INPUT_SLOTS[w?.type] ?? [];
    for (const key of Object.keys(bind)) {
      if (bind[key] !== name) continue;
      if (!slots.includes(key)) return false; // тег нужен виджету-индикатору
      asInput = true;
    }
  }
  return asInput;
};

/** Детерминированно сопоставляет теги панели переменным МК. Один и тот же результат для генератора и для режима Live. */
export const tagVars = (panel: Panel | null | undefined): TagVar[] => {
  const tags = Array.isArray(panel?.tags) ? (panel as Panel).tags : [];
  const used = new Set<string>(RESERVED);
  const out: TagVar[] = [];
  tags.forEach((tag) => {
    if (!tag || typeof tag.name !== 'string' || !tag.name) return;
    const writable = !!tag.writable || !!tag.outputOnly;
    const outputOnly = !!tag.outputOnly;
    const isSystemTag = tag.name === panel?.soundTag || tag.name === panel?.notifyTag;
    if (!writable && !isSystemTag && isDeadInputTag(panel as Panel, tag.name)) return;
    const base = sanitizeIdent(tag.name);
    const hasPair = writable && !outputOnly;
    const free = (id: string) =>
      !used.has(id) && (!hasPair || (!used.has(`${id}_out`) && !used.has(`${id}_in`)));
    let ident = base;
    for (let n = 1; !free(ident); n++) ident = `${base}_${n}`;
    used.add(ident);
    if (hasPair) {
      used.add(`${ident}_out`);
      used.add(`${ident}_in`);
    }
    out.push({ tag, ident, ctype: tagCType(tag), writable, outputOnly });
  });
  return out;
};

/** Признак «это конфигурация старого формата (виджеты Konva)». */
export const isLegacyConfig = (raw: unknown): boolean => Array.isArray(raw);
