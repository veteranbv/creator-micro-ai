'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {configure}=require('../device/configure');

for(const [kind,initial] of [['malformed','{broken'],['unsupported','{"version":2}'],['unreadable',null]]) test('restore repairs '+kind+' current data',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'profile-test-'));
 try {
  const good={version:1,profiles:[],macros:[]};
  const backup=path.join(dir,'saved.json');fs.writeFileSync(backup,JSON.stringify(good));
  let data=initial,writes=0,disconnects=0;
  const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
   WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){disconnects++;}},
   WLRPCApi:class{
    async readFileChunked(){if(data===null)throw Error('UNREADABLE');return data;}
    async writeFileChunkedFromStr(name,value){writes++;data=value;return {ok:true};}
   }};
  const backupBase=path.join(dir,'recovery');
  const result=await configure('--restore',backup,kit,{backupBase,log:()=>{},onBackup:()=>{throw Error('no restore would accept this copy');}});
  assert.equal(result.matches,false,'a restored keymap is not the shipped profile');
  assert.equal(writes,1);assert.equal(disconnects,1);assert.deepEqual(JSON.parse(data),good);
  if(initial!==null){
   const saved=path.join(backupBase,fs.readdirSync(backupBase)[0],'keymap.before.json');
   assert.equal(fs.readFileSync(saved,'utf8'),initial);
  }else assert.equal(fs.existsSync(backupBase),false);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('apply refuses damaged current data before writing',async()=>{
 let writes=0;
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){}},
  WLRPCApi:class{async readFileChunked(){return '{broken';}async writeFileChunkedFromStr(){writes++;}}};
 await assert.rejects(configure('--apply',undefined,kit,{log:()=>{}}));assert.equal(writes,0);
});

for(const command of ['--check','--apply']) for(const macros of [undefined,null,{},'invalid'])
test(command+' rejects non-array current macros: '+JSON.stringify(macros),async()=>{
 let writes=0,disconnects=0;
 const messages=[];
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){disconnects++;}},
  WLRPCApi:class{async readFileChunked(){return JSON.stringify({version:1,profiles:[],macros});}async writeFileChunkedFromStr(){writes++;}}};
 await assert.rejects(configure(command,undefined,kit,{log:message=>messages.push(message)}),/INVALID_MACROS/);
 assert.equal(writes,0);assert.equal(disconnects,1);assert.deepEqual(messages,[]);
});

test('check accepts both current arrays without writing',async()=>{
 let writes=0,disconnects=0;
 const messages=[];
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){disconnects++;}},
  WLRPCApi:class{async readFileChunked(){return JSON.stringify({version:1,profiles:[],macros:[]});}async writeFileChunkedFromStr(){writes++;}}};
 const result=await configure('--check',undefined,kit,{log:message=>messages.push(message)});
 assert.equal(result.matches,false);
 assert.equal(writes,0);assert.equal(disconnects,1);assert.match(messages[0],/Compatible keymap schema/);
});

test('check detects the exact profile without a backup or write',async()=>{
 let writes=0,backups=0;
 const data=fs.readFileSync(path.join(__dirname,'../device/keymap.json'),'utf8');
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){}},
  WLRPCApi:class{async readFileChunked(){return data;}async writeFileChunkedFromStr(){writes++;}}};
 const result=await configure('--check',undefined,kit,{log:()=>{},onBackup:()=>{backups++;}});
 assert.equal(result.matches,true);assert.equal(writes,0);assert.equal(backups,0);
});

for(const failReadback of [false,true]) test('apply reports recovery before writing, readback failure='+failReadback,async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'profile-test-'));
 try{
  const before=JSON.stringify({version:1,profiles:[],macros:[]});
  let data=before,backupPath,disconnects=0;
  const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
   WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){disconnects++;}},
   WLRPCApi:class{
    async readFileChunked(){return data;}
    async writeFileChunkedFromStr(name,value){
     assert.ok(backupPath);assert.equal(fs.readFileSync(backupPath,'utf8'),before);
     assert.equal(fs.statSync(backupPath).mode&0o777,0o600);
     data=failReadback?before:value;return {ok:true};
    }
   }};
  const operation=configure('--apply',undefined,kit,{backupBase:dir,log:()=>{},onBackup:file=>{backupPath=file;}});
  if(failReadback) await assert.rejects(operation,/READBACK_MISMATCH/);
  else assert.equal((await operation).matches,true);
  assert.equal(disconnects,1);assert.ok(backupPath);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('a connection that fails to close keeps the verified result and the first error',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'profile-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let data=JSON.stringify({version:1,profiles:[],macros:[]}),stuck=false;
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){throw Error('CLOSE_FAILED');}},
  WLRPCApi:class{async readFileChunked(){return data;}async writeFileChunkedFromStr(name,value){if(!stuck)data=value;return {ok:true};}}};
 const options={backupBase:dir,log:()=>{}};
 assert.equal((await configure('--check',undefined,kit,options)).matches,false);
 assert.equal((await configure('--apply',undefined,kit,options)).matches,true);
 data=JSON.stringify({version:1,profiles:[],macros:[]});stuck=true;
 await assert.rejects(configure('--apply',undefined,kit,options),/READBACK_MISMATCH/);
});

test('after a failure the reported recovery copy still leads back',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'profile-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const own=JSON.stringify({version:1,profiles:[{name:'own'}],macros:[]});
 let device,arrives,readable,messages,reported;
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){readable=true;return true;}async disconnect(){}},
  WLRPCApi:class{async readFileChunked(){if(!readable)throw Error('GONE');return device;}
   async writeFileChunkedFromStr(name,value){device=value.slice(0,value.length*arrives);readable=arrives===2;return {ok:true};}}};
 // How much of a write arrives: half of it, all of it without a readback, or all of it with one.
 const run=(command,file,share)=>{arrives=share;messages=[];reported=[];
  return configure(command,file,kit,{backupBase:path.join(dir,'backups'),log:line=>messages.push(line),onBackup:copy=>reported.push(copy)});};
 for(const left of [.5,1]){
  device=own;
  await assert.rejects(run('--apply',undefined,left));
  const [copy]=reported;
  assert.equal(fs.readFileSync(copy,'utf8'),own);assert.equal(messages[0],'Recovery copy: '+copy);
  if(left===1){
   assert.equal((await run('--apply',undefined,2)).matches,true);
   assert.deepEqual(reported,[],'the kit profile that a failed attempt left is no way back');
   assert.match(messages[0],/^Saved what the device held: /);
  }
  const held=device;
  await run('--restore',copy,2);
  const [label,saved]=messages[0].split(': ');
  assert.equal(device,own);
  assert.equal(label,'Saved what the device held');assert.match(messages[1],/repeat it with the same recovery copy/);
  assert.equal(fs.readFileSync(saved,'utf8'),held,'everything the device held is saved, complete or not');
  assert.deepEqual(reported,left===1?[saved]:[],'only a complete keymap can undo a restore');
 }
});

for(const deviceType of ['creator_micro_v2_base','creator_micro_v2_pro'])
test('the profile check opens a device that the kit calls '+deviceType,async()=>{
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType}];}},
  WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){}},
  WLRPCApi:class{async readFileChunked(){return JSON.stringify({version:1,profiles:[],macros:[]});}}};
 assert.deepEqual(await configure('--check',undefined,kit,{log:()=>{}}),{matches:false});
});

// The device was read back before the close, so the close cannot change the result.
for(const [name,disconnect] of [['stuck',()=>new Promise(()=>{})],['failed',async()=>{throw Error('PRIVATE_SENTINEL');}],
 ['late and failed',()=>new Promise((_,reject)=>setTimeout(()=>reject(Error('PRIVATE_SENTINEL')),40))]])
test('a '+name+' close does not change a verified result',{timeout:5000},async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'profile-test-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 let data='{"version":1,"profiles":[],"macros":[]}';
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){return true;}disconnect(){return disconnect();}},
  WLRPCApi:class{async readFileChunked(){return data;}async writeFileChunkedFromStr(file,value){data=value;return {ok:true};}}};
 const started=Date.now();
 assert.deepEqual(await configure('--apply',undefined,kit,{backupBase:base,log:()=>{},closeTimeoutMs:20}),{matches:true});
 assert.ok(Date.now()-started<2000);
 await new Promise(resolve=>setTimeout(resolve,60));
});

for(const close of ['return new Promise(()=>{});','throw Error();'])
test('the profile command ends when the device stays open after: '+close,{timeout:10000},async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'profile-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const vendor=path.join(dir,'vendor.js');
 fs.writeFileSync(vendor,`const Module=require('node:module'),load=Module._load;
const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
 WLDeviceCommImpl:class{async connect(){setInterval(()=>{},1000);return true;}async disconnect(){${close}}},
 WLRPCApi:class{async readFileChunked(){return '{"version":1,"profiles":[],"macros":[]}';}}};
Module._load=function(name,...rest){return name.endsWith('/wl-device-kit')?kit:Reflect.apply(load,this,[name,...rest]);};`);
 const child=spawn(process.execPath,['-r',vendor,path.join(__dirname,'../device/configure.js'),'--setup','--check'],{stdio:['ignore','pipe','ignore']});
 t.after(()=>child.kill('SIGKILL'));
 let output='';child.stdout.on('data',data=>{output+=data;});
 const ended=await Promise.race([new Promise(resolve=>child.once('close',resolve)),new Promise(resolve=>setTimeout(resolve,8000,'still running'))]);
 assert.equal(ended,0);assert.equal(output,'{"type":"complete","matches":false}\n');
});

// Every refusal below must happen before the device is written.
const profile={version:1,profiles:[],macros:[]};
const supported={deviceType:'creator_micro_v2'};
for(const [name,{command='--apply',saved,devices=[supported],connects=true,current=profile},code,opened] of [
 ['an unknown command',{command:'--erase'},/USE_CHECK_APPLY_OR_RESTORE/,0],
 ['a restore without a recovery copy',{command:'--restore'},/BACKUP_PATH_REQUIRED/,0],
 ['no device',{devices:[]},/EXACTLY_ONE_DEVICE_REQUIRED/,0],
 ['two devices',{devices:[supported,supported]},/EXACTLY_ONE_DEVICE_REQUIRED/,0],
 ['another device type',{devices:[{deviceType:'other'}]},/EXACTLY_ONE_DEVICE_REQUIRED/,0],
 ['a refused connection',{connects:false},/CONNECT_FAILED/,1],
 ['a recovery copy of another version',{command:'--restore',saved:{...profile,version:2}},/UNSUPPORTED_BACKUP/,1],
 ['a recovery copy without profiles',{command:'--restore',saved:{version:1,macros:[]}},/INVALID_BACKUP/,1],
 ['a recovery copy without macros',{command:'--restore',saved:{version:1,profiles:[]}},/INVALID_BACKUP/,1],
 ['a device keymap of another version',{current:{...profile,version:2}},/UNSUPPORTED_KEYMAP_VERSION/,1],
 ['a device keymap without profiles',{current:{version:1,macros:[]}},/INVALID_PROFILES/,1],
]) test(name+' is refused before writing',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'profile-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const copy=saved&&path.join(dir,'saved.json');if(saved)fs.writeFileSync(copy,JSON.stringify(saved));
 let connections=0,writes=0,data=JSON.stringify(current);
 const kit={WLDeviceDiscovery:class{findWLDevices(){return devices;}},
  WLDeviceCommImpl:class{async connect(){connections++;return connects;}async disconnect(){}},
  WLRPCApi:class{async readFileChunked(){return data;}async writeFileChunkedFromStr(file,value){writes++;data=value;return {ok:true};}}};
 await assert.rejects(configure(command,copy,kit,{backupBase:path.join(dir,'recovery'),log:()=>{}}),code);
 assert.equal(writes,0);assert.equal(connections,opened);
});
