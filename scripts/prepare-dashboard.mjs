import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const dash = file => read('public/crablogic/' + file);
const write = (file, data) => fs.writeFileSync(path.join(root, file), data);
const ctx = {};
ctx.window = ctx;
for (const name of ['core','widgets']) vm.runInNewContext(dash('src/' + name + '.js'), ctx);
const { widgets, pageProps } = ctx.CL.getSchema();
const slots = {};
const warnings = [];
const fields = new Set(['text','number','password','color','select','bool']);
for (const w of widgets) {
  // A read-only select still displays the initial controller value.
  slots[w.type] = w.tags.filter(t => t.writable && w.type !== 'select').map(t => t.key);
  for (const tag of w.tags) {
    if (!tag.types.length || tag.types.some(t => !['bool','string','number'].includes(t)))
      warnings.push(w.type + ': неизвестный тип тега ' + tag.key);
  }
  for (const p of w.props) if (!fields.has(p.type)) warnings.push(w.type + ': тип свойства ' + p.type);
}
for (const p of pageProps) if (!fields.has(p.type)) warnings.push('Настройки страницы: ' + p.type);
const json = JSON.stringify(slots, null, 2) + '\n';
const generated = 'src/widgetSlots.json';
const previous = fs.existsSync(path.join(root, generated)) ? JSON.parse(read(generated)) : {};
for (const type of new Set([...Object.keys(previous), ...Object.keys(slots)])) {
  if (JSON.stringify(previous[type]) !== JSON.stringify(slots[type])) warnings.push('Изменились интерфейсы виджета ' + type);
}
for (const msg of warnings) console.warn('[FLProg] ' + msg);
console.log('[FLProg] Зарегистрировано виджетов: ' + widgets.length);
if (process.argv.includes('--check')) {
  if (warnings.length) process.exitCode = 1;
} else {
  // Keep FLProg controls isolated from the upstream editor.
  let editor = dash('src/editor.js');
  // FLProg uses half-cell snapping; preserve all existing panel coordinates and sizes.
  const replaceOne = (before, after) => {
    if (editor.split(before).length !== 2) throw Error('Несовместимая сетка CrabDashbord: ' + before);
    editor = editor.replace(before, () => after);
  };
  replaceOne('if (!free) return Math.round(v);', 'if (!free) return Math.round(v * 2) / 2;');
  replaceOne('step = free ? (1 / gridCell()) : 1;', 'step = free ? (1 / gridCell()) : 0.5;');
  replaceOne('for (var y = 0; y + h <= rows; y++)', 'for (var y = 0; y + h <= rows; y += 0.5)');
  replaceOne('for (var x = 0; x + w <= cols; x++)', 'for (var x = 0; x + w <= cols; x += 0.5)');
  replaceOne('Math.min(cols - ww, gx | 0)', 'Math.min(cols - ww, Math.floor(gx * 2) / 2)');
  replaceOne('Math.min(rows - wh, gy | 0)', 'Math.min(rows - wh, Math.floor(gy * 2) / 2)');
  replaceOne('for (var yy = y; yy + wh <= rows; yy++)', 'for (var yy = y; yy + wh <= rows; yy += 0.5)');
  replaceOne('Math.floor((clientX - m.rect.left) / m.sx)', 'Math.floor((clientX - m.rect.left) / m.sx * 2) / 2');
  replaceOne('Math.floor((clientY - m.rect.top) / m.sy)', 'Math.floor((clientY - m.rect.top) / m.sy * 2) / 2');
  replaceOne('Math.min(gridCols() - 1, x)', 'Math.min(gridCols() - 0.5, x)');
  replaceOne('Math.min(gridRows() - 1, y)', 'Math.min(gridRows() - 0.5, y)');

  const extend = (marker, code) => {
    if (editor.split(marker).length !== 2) throw Error('Несовместимая версия CrabDashbord: ' + marker);
    editor = editor.replace(marker, () => marker + '\n' + code);
  };
  extend('CL.exposeApi({', read('scripts/dashboard-api.inc'));
  extend('function setView(v) {', "    if (v && v.edit === true && conn && conn.type === 'sim') { conn.type = 'none'; connect(); }");
  extend('function save() {', "    postToParent({cl:'flprog-save', status:'Изменено…'});");
  extend('var m = exportModel();', "      var saved = false;");
  editor = editor.replace("localStorage.setItem(LS_PANEL, JSON.stringify(m));", "localStorage.setItem(LS_PANEL, JSON.stringify(m)); saved = true;");
  extend("postToParent({ cl: 'panel', panel: m });", "      postToParent({cl:'flprog-save', status:saved ? 'Сохранено' : 'Не сохранено'});");
  extend('function createWidgetTags(def, widgetId, page, props) {',
    "    if (def.type === 'select') def = Object.assign({}, def, { tags: def.tags.map(function(t) { return Object.assign({}, t, { writable: true }); }) });");
  editor += '\n';
  const html = dash('index.html').replace('</head>', '<link rel="stylesheet" href="flprog-frame.css"></head>').replace(/<script src="src\/crab-(?:ws|bridge)\.js"><\/script>/g, '')
    .replaceAll('"src/', '"crablogic/src/').replace('"crablogic/src/editor.js"', '"flprog-editor.js"');
  if (!html.includes('"flprog-editor.js"') || /crab-(bridge|ws)\.js/.test(html)) throw Error('Проверьте подключение редактора FLProg');
  write('public/flprog-editor.js', editor);
  write('public/flprog-editor.html', html);
  write(generated, json);
}
