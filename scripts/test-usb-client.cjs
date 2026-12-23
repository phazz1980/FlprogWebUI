const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText,f);
const {connectUsb,parseConfigChunk}=require('../client-app/src/usb.ts');
const {generateClientPanel}=require('../src/generator.ts');
(async()=>{
 const json=generateClientPanel({version:1,title:'Панель',tags:[{name:'Relay',type:'bool',writable:true}],widgets:[]});
 const sig=JSON.parse(json).__usbSignature, bytes=Buffer.from(json);
 let logs=[], closed=false, simulateWrong=false;
 global.window={setTimeout,clearTimeout,__TAURI__:{core:{invoke:async(cmd,args={})=>{
   logs.push([cmd,args]); if(cmd==='usb_open'){closed=false;return [7,simulateWrong?'ffffffff':sig];}
   if(cmd==='usb_close'){closed=true;return;}
   if(cmd!=='usb_request'||closed||args.id!==7)throw Error('Bad session');
   if(args.op==='config'){const at=args.offset;return [at,bytes.length,bytes.subarray(at,at+192).toString('hex')].join(' ');}
   if(args.op==='state')return '{"Relay":true}';
   if(args.op==='set'){assert.equal(args.ident,'Relay');assert.equal(args.value,false);return 'set';}
   throw Error('Unexpected operation');
 }}}};
 const seen = [];
 const cb={onConfig:p=>seen.push(['config',p.__usbSignature]),onState:s=>seen.push(['state',s.Relay]),onStatus:(s)=>seen.push(['status',s])};
 const c=await connectUsb('COM99',cb);await c.write('Relay',false);await c.disconnect();
 assert.equal(closed,true);assert.ok(logs.filter(x=>x[1].op==='config').length>1);assert.ok(seen.some(x=>x[0]==='state'&&x[1]===true));
 logs=[];const m=await connectUsb('COM99',cb,json);await m.disconnect();
 assert.equal(logs.filter(x=>x[1].op==='config').length,0);
 simulateWrong=true;await assert.rejects(connectUsb('COM99',cb,json),/не соответствует/);assert.equal(closed,true);
 assert.throws(()=>parseConfigChunk('0 10 ff',1),/порядок/);
 assert.throws(()=>parseConfigChunk('0 99999999 ff',0),/порядок/);
 console.log('USB client: config chunks, state, write, manual JSON, signature mismatch, cleanup OK');
})().catch(e=>{console.error(e);process.exitCode=1});
