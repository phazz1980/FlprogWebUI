import { encodeUtf16LeWithBom, generateArduinoCode, generateUbiDescription } from './generator';
import { sanitizeIdent, tagVars, Panel } from './crab';

const panel = (tags: any[]): Panel => ({ version: 1, title: 'T', tags, widgets: [] });

describe('tagVars', () => {
  test('sanitizes, transliterates and de-duplicates names', () => {
    expect(sanitizeIdent('Pump1.Run')).toBe('Pump1_Run');
    expect(sanitizeIdent('Насос 1')).toBe('Nasos_1');
    expect(sanitizeIdent('1abc')).toBe('t_1abc');
    const v = tagVars(panel([
      { name: 'A.B', type: 'bool' },
      { name: 'A_B', type: 'bool' },
      { name: 'ui_message', type: 'string' },
    ]));
    expect(v.map((x) => x.ident)).toEqual(['A_B', 'A_B_1', 'ui_message_1']);
  });

  test('writable tag does not collide with another tag _out/_in', () => {
    const v = tagVars(panel([
      { name: 'x_out', type: 'number' },
      { name: 'x', type: 'number', writable: true },
    ]));
    expect(v[0].ident).toBe('x_out');
    expect(v[1].ident).not.toBe('x');
  });
});

describe('generateArduinoCode', () => {
  test('empty panel still produces valid /state JSON start', () => {
    const code = generateArduinoCode(panel([]));
    expect(code).toContain('server->print("{\\"sound_enabled\\":")');
    expect(code).toContain('server->print(",\\"ui_message\\":")');
    const withoutHtml = code.replace(/const char index_html_gz\[\] PROGMEM = "[\s\S]*?";/, '');
    expect(withoutHtml).not.toContain('undefined');
  });

  test('maps tags to variables and protocol keys', () => {
    const code = generateArduinoCode(panel([
      { name: 'Pump1.Run', type: 'bool', writable: true },
      { name: 'Temp', type: 'number', writable: false },
      { name: 'Level', type: 'number', writable: true, cType: 'int' },
      { name: 'Status.Text', type: 'string' },
    ]));
    expect(code).toContain('bool Pump1_Run_out; // out');
    expect(code).toContain('bool Pump1_Run_in; // in');
    expect(code).toContain('float Temp; // in');
    expect(code).toContain('int Level_out; // out');
    expect(code).toContain('String Status_Text; // in');
    expect(code).toContain('else if (varName == "Pump1_Run")');
    expect(code).toContain('Level_out = varVal.toInt();');
    expect(code).not.toContain('varName == "Temp"'); // только записываемые теги
    expect(code).toContain('server->print("{\\"Pump1_Run\\":"); server->print(Pump1_Run_in ? "true" : "false");');
    expect(code).toContain('server->print(",\\"Temp\\":"); if (isnan(Temp) || isinf(Temp)) server->print("null"); else server->print(Temp);');
    expect(code).toContain('server->print(",\\"Status_Text\\":"); printJsonStr(server, Status_Text);');
    expect(code).toContain('void printJsonStr(FLProgWebServer *server, String s)');
    expect(code).toContain('void handleRoot(FLProgWebServer *server);');
    expect(code).toContain('"Pump1_Run":"Pump1.Run"');
  });

  test('embeds the panel JSON as /config and escapes rawliteral terminator', () => {
    const p = panel([{ name: 'A', type: 'bool' }]);
    const code = generateArduinoCode(p);
    expect(code).toContain('"tags":[{"name":"A","type":"bool"}],"widgets":[],"__tagMap":{"A":"A"}');

    const cyrillic = { version: 1, title: 'Панель управления', tags: [], widgets: [] };
    const cyrillicCode = generateArduinoCode(cyrillic);
    expect(cyrillicCode).toContain('\\u041f\\u0430\\u043d\\u0435\\u043b\\u044c');
    expect(cyrillicCode).not.toContain('Панель');
    expect(cyrillicCode).toContain('const char index_html_gz[] PROGMEM = "');
    expect(cyrillicCode).toContain('Content-Encoding: gzip');
    expect(cyrillicCode).toContain('const char config_json[] PROGMEM =');
    expect(cyrillicCode).toContain('memcpy_P(buf, index_html_gz + i, chunk);');
    expect(cyrillicCode).toContain('"__tagMap":{}');
    expect(cyrillicCode).not.toContain('Use external Web app');

    const tricky = { version: 1, title: 'x)rawliteral"y', tags: [], widgets: [] };
    const trickyCode = generateArduinoCode(tricky);
    expect(trickyCode).not.toContain('x)rawliteral"y');
    expect(trickyCode).toContain('x\\u0029rawliteral\\"y');
  });

  test('reserves printJsonStr helper name', () => {
    const v = tagVars(panel([{ name: 'printJsonStr', type: 'string' }]));
    expect(v[0].ident).toBe('printJsonStr_1');
  });

  test('sound_enabled tag drives the global sound flag', () => {
    const code = generateArduinoCode(panel([{ name: 'sound_enabled', type: 'bool', writable: true }]));
    expect(code).toContain('sound_enabled_in = sound_enabled_out;');
    expect(code).not.toContain('bool sound_enabled; // in');
  });
});

describe('encodeUtf16LeWithBom', () => {
  test('writes UTF-16LE BOM and preserves Cyrillic without Windows-1251 mojibake', () => {
    const text = '<sixx>Панель управления</sixx>';
    const bytes = encodeUtf16LeWithBom(text);
    expect(bytes[0]).toBe(0xff);
    expect(bytes[1]).toBe(0xfe);
    expect(bytes.length).toBe(2 + text.length * 2);
    const decoded = Buffer.from(bytes.slice(2)).toString('utf16le');
    expect(decoded).toBe(text);
  });
});

describe('tag without write bound to input widget', () => {
  it('generates no block input; keeps it when an indicator widget uses the tag', () => {
    const base = { version: 1, tags: [{ name: 'RO', type: 'bool' as const }], widgets: [{ id: 's', type: 'switch', bind: { value: 'RO' } }] };
    expect(tagVars(base as Panel)).toHaveLength(0);
    expect(generateArduinoCode(base as Panel)).not.toContain('bool RO; // in');
    const withLamp = { ...base, widgets: [...base.widgets, { id: 'l', type: 'lamp', bind: { value: 'RO' } }] };
    expect(tagVars(withLamp as Panel)).toHaveLength(1);
    expect(generateArduinoCode(withLamp as Panel)).toContain('bool RO; // in');
  });

  it('generates outputOnly writable tag as // out without _in', () => {
    const code = generateArduinoCode(panel([{ name: 'Btn', type: 'bool', writable: true, outputOnly: true }]));
    expect(code).toContain('bool Btn; // out');
    expect(code).not.toContain('Btn_in');
    expect(code).not.toContain('Btn_out');
    expect(code).toContain('else if (varName == "Btn")');
    expect(code).toContain('Btn = (varVal == "1" || varVal.equalsIgnoreCase("true"));');
    expect(code).toContain('server->print("{\\"Btn\\":"); server->print(Btn ? "true" : "false");');
  });

  it('builds .ubi description with tag names, pins and widget labels', () => {
    const p: Panel = {
      version: 1,
      title: 'T',
      tags: [
        { name: 'Pump1.Run', type: 'bool', writable: true, outputOnly: true },
        { name: 'Temp', type: 'number', writable: false },
        { name: 'Valve.Open', type: 'bool', writable: true },
      ],
      widgets: [
        { id: 'sw', type: 'switch', bind: { value: 'Pump1.Run' }, props: { label: 'Насос' } },
      ],
    };
    const desc = generateUbiDescription(p);
    expect(desc).toContain('Панель: T');
    expect(desc).toContain('- Pump1.Run (bool) -> Насос');
    expect(desc).toContain('- Temp (float)');
    expect(desc).not.toContain('выход:');
  });
});
