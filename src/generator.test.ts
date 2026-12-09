import { generateArduinoCode } from './generator';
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
    expect(code).not.toContain('undefined');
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
    expect(code).toContain('server->print(",\\"Temp\\":"); server->print(Temp);');
  });

  test('embeds the panel JSON as /config', () => {
    const p = panel([{ name: 'A', type: 'bool' }]);
    const code = generateArduinoCode(p);
    expect(code).toContain(JSON.stringify(p));
  });

  test('sound_enabled tag drives the global sound flag', () => {
    const code = generateArduinoCode(panel([{ name: 'sound_enabled', type: 'bool', writable: true }]));
    expect(code).toContain('sound_enabled_in = sound_enabled_out;');
    expect(code).not.toContain('bool sound_enabled; // in');
  });
});
