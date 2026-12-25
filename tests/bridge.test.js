'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {PassThrough}=require('node:stream');
const {EventEmitter}=require('node:events');
const {commandFrom,frameInput,unwrap,run,minLayer,maxLayer,KIT_UNAVAILABLE_EXIT_CODE}=require('../helper/Resources/worklouder_device_bridge');
test('commands accept only fixed focus tokens and positive integer IDs',()=>{
  for(const token of ['cc.worklouder.ai.codex','cc.worklouder.ai.chatgpt','cc.worklouder.ai.claude-code','cc.worklouder.ai.claude','cc.worklouder.ai.antigravity']){
    const c={type:'focus',token,requestId:1};
    assert.deepEqual(commandFrom(JSON.stringify(c)),c);
  }
  const c={type:'focus',token:'cc.worklouder.ai.codex',requestId:1};
  for(const bad of [{...c,token:'__proto__'},{...c,requestId:-1},{...c,type:'shell'},{...c,requestId:'1'},null])
    assert.equal(commandFrom(JSON.stringify(bad)),null);
  assert.equal(commandFrom('x'.repeat(5000)),null);
  assert.equal(minLayer,1);assert.equal(maxLayer,5);assert.equal(KIT_UNAVAILABLE_EXIT_CODE,2);
});
test('framing handles split lines, exact limits, rejects oversized records and recovers',()=>{
  const stream=new PassThrough(), lines=[];let errors=0;
  frameInput(stream,s=>lines.push(s),()=>errors++);
  stream.write('ab');stream.write('c\n');
  const exact='y'.repeat(4096);
  stream.write(exact+'\n');
  stream.write('x'.repeat(4097)+'\nok\n');
  stream.write('z'.repeat(3000));stream.write('z'.repeat(2000));stream.write('\nfinal\n');
  assert.deepEqual(lines,['abc',exact,'ok','final']);assert.equal(errors,2);
});
test('RPC failure discards vendor error text',()=>{
  assert.throws(()=>unwrap({ok:false,error:{message:'PRIVATE_SENTINEL'}}),{message:'RPC_FAILED'});
  assert.equal(unwrap({ok:true,value:4}),4);
});
test('mock USB emits only protocol data, supports Layer 5 and closes when the parent closes',async()=>{
  let layer=1, disconnected=0, exited=false; const tokens=[];
  const io=new EventEmitter();io.stdin=new PassThrough();io.stdout=new PassThrough();io.exit=()=>{exited=true;};
  let output='';io.stdout.on('data',d=>output+=d);
  const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
    WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){disconnected++;}},
    WLRPCApi:class{async getDeviceStatus(){return {ok:true,value:{selectedLayerIndex:layer}};}
      async sendFocusApp(v){tokens.push(v.process);layer=v.process==='cc.worklouder.ai.antigravity'?5:2;return {ok:true};}}};
  await run(kit,io);
  await new Promise(r=>setImmediate(r));
  io.stdin.write(JSON.stringify({type:'focus',token:'cc.worklouder.ai.chatgpt',requestId:7})+'\n');
  io.stdin.write(JSON.stringify({type:'focus',token:'cc.worklouder.ai.antigravity',requestId:8})+'\n');
  await new Promise(r=>setImmediate(r));io.stdin.end();
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(tokens,['cc.worklouder.ai.chatgpt','cc.worklouder.ai.antigravity']);assert.equal(disconnected,1);assert.ok(exited);
  assert.deepEqual(output.trim().split('\n').map(JSON.parse),[
    {type:'ready',layer:1},
    {type:'applied',requestId:7,layer:2},
    {type:'applied',requestId:8,layer:5}
  ]);
});
test('disconnect connection event triggers immediate single recovery without leaking vendor errors',async()=>{
  const io=new EventEmitter();io.stdin=new PassThrough();io.stdout=new PassThrough();
  let listener, output='', disconnects=0, unsubscribed=0;
  const exited=new Promise(resolve=>{io.exit=resolve;});
  io.stdout.on('data',d=>output+=d);
  const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
    WLDeviceCommImpl:class{
      onConnectionEvent(cb){listener=cb;return ()=>{unsubscribed++;};}
      async connect(){return true;}
      async disconnect(){disconnects++;listener?.({type:1});}
    },
    WLRPCApi:class{async getDeviceStatus(){return {ok:true,value:{selectedLayerIndex:5}};}}};
  await run(kit,io);
  await new Promise(r=>setImmediate(r));
  listener({type:0});
  assert.doesNotMatch(output,/"error"/);
  listener({type:1,error:{message:'PRIVATE_SENTINEL'}});
  assert.equal(await exited,1);
  assert.equal(disconnects,1);assert.equal(unsubscribed,1);
  assert.doesNotMatch(output,/PRIVATE_SENTINEL/);
  assert.deepEqual(output.trim().split('\n').map(JSON.parse),[{type:'ready',layer:5},{type:'error'}]);
  io.stdin.end();
});
test('layer above maxLayer triggers recovery without reopening handle',async()=>{
  const io=new EventEmitter();io.stdin=new PassThrough();io.stdout=new PassThrough();
  const exited=new Promise(resolve=>{io.exit=resolve;});
  const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
    WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){}},
    WLRPCApi:class{async getDeviceStatus(){return {ok:true,value:{selectedLayerIndex:6}};}}};
  await run(kit,io);
  assert.equal(await exited,1);
  io.stdin.end();
});
test('a stalled vendor operation exits the child for parent recovery',async()=>{
 const io=new EventEmitter();io.stdin=new PassThrough();io.stdout=new PassThrough();
 let exitCode;io.exit=code=>{exitCode=code;};
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){return true;}async disconnect(){}},
  WLRPCApi:class{getDeviceStatus(){return new Promise(()=>{});}}};
 await run(kit,io,{operationTimeoutMs:10});
 await new Promise(resolve=>setTimeout(resolve,30));
 assert.equal(exitCode,1);
 io.stdin.end();
});

for (const failure of ['constructor', 'connect', 'status', 'focus', 'disconnect']) {
 test(`native ${failure} failure exits without reopening a handle`, async()=>{
  const io=new EventEmitter();io.stdin=new PassThrough();io.stdout=new PassThrough();
  let constructed=0,opened=0,closed=0,output='';
  const exited=new Promise(resolve=>{io.exit=resolve;});
  io.stdout.on('data',d=>output+=d);
  const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
   WLDeviceCommImpl:class{
    constructor(){constructed++;if(failure==='constructor')throw Error('PRIVATE_SENTINEL');}
    async connect(){opened++;if(failure==='connect')throw Error('PRIVATE_SENTINEL');return true;}
    async disconnect(){closed++;if(failure==='disconnect')throw Error('PRIVATE_SENTINEL');}},
   WLRPCApi:class{
    async getDeviceStatus(){if(failure==='status'||failure==='disconnect')throw Error('PRIVATE_SENTINEL');return {ok:true,value:{selectedLayerIndex:1}};}
    async sendFocusApp(){throw Error('PRIVATE_SENTINEL');}}};
  await run(kit,io);
  io.stdin.write(JSON.stringify({type:'focus',token:'cc.worklouder.ai.chatgpt',requestId:1})+'\n');
  assert.equal(await exited,1);
  assert.equal(constructed,1);
  assert.equal(opened,failure==='constructor'?0:1);assert.equal(closed,failure==='constructor'?0:1);
  io.stdin.write(JSON.stringify({type:'focus',token:'cc.worklouder.ai.codex',requestId:2})+'\n');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(constructed,1);assert.equal(opened,failure==='constructor'?0:1);
  assert.doesNotMatch(output,/PRIVATE_SENTINEL/);
  assert.ok(output.includes('"type":"error"'));
  io.stdin.end();
 });
}

test('stalled cleanup exits at the operation deadline', {timeout:2000}, async()=>{
 const io=new EventEmitter();io.stdin=new PassThrough();io.stdout=new PassThrough();
 const exited=new Promise(resolve=>{io.exit=resolve;});
 const kit={WLDeviceDiscovery:class{findWLDevices(){return [{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{async connect(){throw Error('PRIVATE_SENTINEL');}disconnect(){return new Promise(()=>{});}}};
 await run(kit,io,{operationTimeoutMs:10});
 assert.equal(await exited,1);
 io.stdin.end();
});

for (const count of [0,2]) {
 test(`${count} devices does not open a handle or crash the child`,async()=>{
  const io=new EventEmitter();io.stdin=new PassThrough();io.stdout=new PassThrough();
  let opened=0,code;
  const exited=new Promise(resolve=>{io.exit=value=>{code=value;resolve(value);};});
  const kit={WLDeviceDiscovery:class{findWLDevices(){return Array.from({length:count},()=>({deviceType:'creator_micro_v2'}));}},
   WLDeviceCommImpl:class{constructor(){opened++;}}};
  await run(kit,io);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(opened,0);assert.equal(code,undefined);
  io.stdin.end();
  assert.equal(await exited,0);
 });
}

// Synthetic device for the guards below. `vendor` overrides single vendor calls.
function bridge(t,vendor={}) {
 const io=new EventEmitter();io.stdin=new PassThrough();io.stdout=new PassThrough();
 // Closing input also stops polling when an assertion fails, so the run cannot hang.
 t.after(()=>io.stdin.end());
 const state={messages:[],exits:[],calls:[],layer:1,parent:io};
 io.exit=code=>{state.exits.push(code);};
 io.stdout.on('data',data=>state.messages.push(...data.toString().trim().split('\n').map(line=>JSON.parse(line))));
 const call=(name,fallback)=>async value=>{state.calls.push(name);return vendor[name]?vendor[name](state,value):fallback?.(value);};
 state.kit={WLDeviceDiscovery:class{findWLDevices(){state.calls.push('find');return vendor.devices||[{deviceType:'creator_micro_v2'}];}},
  WLDeviceCommImpl:class{onConnectionEvent(listener){state.event=listener;}connect=call('connect',device=>{state.device=device;return true;});disconnect=call('disconnect');},
  WLRPCApi:class{
   getDeviceStatus=call('status',()=>({ok:true,value:{selectedLayerIndex:state.layer}}));
   sendFocusApp=call('focus',()=>{state.layer=2;return {ok:true};});}};
 state.focus=requestId=>io.stdin.write(JSON.stringify({type:'focus',token:'cc.worklouder.ai.chatgpt',requestId})+'\n');
 state.count=name=>state.calls.filter(entry=>entry===name).length;
 return state;
}
const settle=async(turns=5)=>{for(let turn=0;turn<turns;turn++)await new Promise(resolve=>setImmediate(resolve));};
const stalled=()=>new Promise(()=>{});

test('oversized commands and request ID zero are rejected',()=>{
 const command={type:'focus',token:'cc.worklouder.ai.codex',requestId:1};
 assert.equal(commandFrom(JSON.stringify({...command,requestId:0})),null);
 assert.equal(commandFrom(JSON.stringify({...command,extra:'x'.repeat(4096)})),null);
});
test('a malformed command is reported and the next one still works',async t=>{
 const b=bridge(t);await run(b.kit,b.parent);await settle();
 b.parent.stdin.write('{}\n');b.focus(3);await settle();
 assert.deepEqual(b.messages,[{type:'ready',layer:1},{type:'error'},{type:'applied',requestId:3,layer:2}]);
});
test('a device that stays on another layer is reported with its request ID',async t=>{
 const b=bridge(t,{focus:()=>({ok:true})});await run(b.kit,b.parent);await settle();
 b.focus(3);await settle();
 assert.deepEqual(b.messages,[{type:'ready',layer:1},{type:'error',requestId:3}]);assert.deepEqual(b.exits,[1]);
});
for (const layer of [0,1.5,'1',undefined]) {
 test(`device layer ${JSON.stringify(layer)} is never reported as ready`,async t=>{
  const b=bridge(t,{status:()=>({ok:true,value:{selectedLayerIndex:layer}})});await run(b.kit,b.parent);await settle();
  assert.deepEqual(b.messages,[{type:'error'}]);assert.deepEqual(b.exits,[1]);
 });
}
test('a refused connection is never reported as ready',async t=>{
 const b=bridge(t,{connect:()=>false});await run(b.kit,b.parent);await settle();
 assert.deepEqual(b.messages,[{type:'error'}]);assert.deepEqual(b.exits,[1]);
});
for (const deviceType of ['creator_micro_v2','creator_micro_v2_base','creator_micro_v2_pro']) {
 test(`a Creator Micro 2 is opened under the name ${deviceType}`,async t=>{
  const supported={deviceType};
  const b=bridge(t,{devices:[{deviceType:'other'},supported]});await run(b.kit,b.parent);await settle();
  assert.equal(b.device,supported);assert.deepEqual(b.messages,[{type:'ready',layer:1}]);
 });
}
for (const deviceType of ['codex_micro','creator_micro','creator_micro_v3',undefined]) {
 test(`a device called ${deviceType} is not opened`,async t=>{
  const b=bridge(t,{devices:[{deviceType}]});await run(b.kit,b.parent);await settle();
  assert.equal(b.count('connect'),0);assert.deepEqual(b.messages,[{type:'error'}]);
 });
}
test('two Creator Micro 2 with different names are still two devices',async t=>{
 const b=bridge(t,{devices:[{deviceType:'creator_micro_v2_base'},{deviceType:'creator_micro_v2_pro'}]});
 await run(b.kit,b.parent);await settle();
 assert.equal(b.count('connect'),0);
});
test('a request right after a failed search does not search again',async t=>{
 const b=bridge(t,{devices:[]});await run(b.kit,b.parent);await settle();
 b.focus(3);await settle();
 assert.equal(b.count('find'),1);assert.deepEqual(b.messages,[{type:'error'},{type:'error',requestId:3}]);
});
test('a connection event during connect does not end the child',async t=>{
 const b=bridge(t,{connect:state=>{state.event({type:1});return true;}});await run(b.kit,b.parent);await settle();
 assert.deepEqual(b.messages,[{type:'ready',layer:1}]);assert.deepEqual(b.exits,[]);
});
test('finished operations do not trip the deadline later',async t=>{
 const b=bridge(t);await run(b.kit,b.parent,{operationTimeoutMs:20});await settle();
 b.focus(3);await new Promise(resolve=>setTimeout(resolve,80));
 assert.deepEqual(b.exits,[]);assert.deepEqual(b.messages,[{type:'ready',layer:1},{type:'applied',requestId:3,layer:2}]);
});
test('cleanup after a disconnect event is bounded',async t=>{
 const b=bridge(t,{disconnect:stalled});await run(b.kit,b.parent,{operationTimeoutMs:20});await settle();
 b.event({type:1});await new Promise(resolve=>setTimeout(resolve,80));
 assert.deepEqual(b.exits,[1]);
});
test('a slow device gets a bounded queue and one waiting poll',async t=>{
 t.mock.timers.enable({apis:['setInterval']});
 let release;const wait=new Promise(resolve=>{release=resolve;});
 const b=bridge(t,{status:async state=>{await wait;return {ok:true,value:{selectedLayerIndex:state.layer}};}});
 await run(b.kit,b.parent);await settle();
 // Eight waiting polls would leave no room for a request.
 t.mock.timers.tick(750*10);
 for(let requestId=1;requestId<=9;requestId++)b.focus(requestId);
 await settle();
 assert.deepEqual(b.messages,[{type:'error'},{type:'error'}]);
 release();await settle(60);
 assert.deepEqual(b.messages.filter(message=>message.type==='applied').map(message=>message.requestId),[1,2,3,4,5,6,7]);
});
for (const signal of ['SIGTERM','SIGINT']) {
 test(`${signal} disconnects the device and exits cleanly`,async t=>{
  const b=bridge(t);await run(b.kit,b.parent);await settle();
  b.parent.emit(signal);await settle();
  assert.equal(b.count('disconnect'),1);assert.deepEqual(b.exits,[0]);
 });
}
test('a stalled operation cannot delay a stop for more than two seconds',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const b=bridge(t,{status:stalled});await run(b.kit,b.parent);await settle();
 b.parent.stdin.end();await settle();
 t.mock.timers.tick(1999);assert.deepEqual(b.exits,[]);
 t.mock.timers.tick(1);assert.deepEqual(b.exits,[0]);
});
