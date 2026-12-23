const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const ts = require('typescript'), assert = require('node:assert/strict');
require.extensions['.ts'] = (m,f) => m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText,f);
const {generateArduinoCode,generateClientPanel} = require('../src/generator.ts');
const ctx = { window:{}, console, crypto:require('node:crypto').webcrypto };
vm.createContext(ctx);
for (const f of ['constants.js','parser.js','generator.js']) vm.runInContext(fs.readFileSync(path.join(__dirname,'../Parser',f),'utf8').replace(/^export /gm,''),ctx,{filename:f});
const {parseArduinoCode,extractFunctionBody,createUbiXmlSixx}=ctx.window;
const panel={version:1,title:'USB test',tags:[{name:'Relay',type:'bool',writable:true},{name:'Target',type:'number',cType:'int',writable:true},{name:'Text',type:'string',writable:true}],widgets:[]};
for (const [usb,manual] of [['only',false],['only',true],['alongside',false]]) {
 const code=generateArduinoCode(panel,{usb,usbManualPanel:manual});
 const p=parseArduinoCode(code);
 const setup=extractFunctionBody(code,'setup'), loop=extractFunctionBody(code,'loop');
 assert.ok(setup.includes('Serial.begin(115200)'));
 assert.ok(loop.includes('_usbLoop();'));
 assert.ok(p.functions._usbLoop.body.includes('static char _usbLine[256]'));
 assert.ok(p.functions._usbHandle.body.includes('PING'));
 assert.equal(p.variables.Relay_out.role,'output');
 assert.equal(p.variables.Relay_in.role,'input');
 assert.ok(p.global_includes.some(x=>JSON.stringify(x).includes('errno.h')));
 const xml=createUbiXmlSixx('USBTest','USB test',p.variables,p.functions,p.global_includes,p.defines,p.extra_declarations,p.static_declarations,setup,loop,false,'USBTest',true);
 assert.ok(xml.includes('_usbLoop'));
 assert.ok(xml.includes('Relay_out'));
 assert.ok(xml.includes('FWUI1'));
 assert.equal(xml.includes('config_json'),!manual);
 console.log(usb,manual?'manual':'stored',p.functions._usbLoop.body.length,xml.length,'OK');
}
console.log('USB UBI parser smoke passed');
