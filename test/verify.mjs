import './v4.mjs';
import './v5.mjs';
import './v6.mjs';
import './v7.mjs';
import './v71.mjs';
import {createHash} from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn,execFile,execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {createInterface} from 'node:readline';

const base = fileURLToPath(new URL('../',import.meta.url));
const source = fs.readFileSync(path.join(base,'plugin/code.js'),'utf8');
const panelHtml = fs.readFileSync(path.join(base,'plugin/ui.html'),'utf8');
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn) {
  for (let i=0;i<150;i++) { if (await fn()) return; await sleep(20); }
  throw Error('Timed out waiting for test condition');
}

// An editor fixture with real bridge canvas code, separate state per document,
// and a message channel to the real HTML panel script.
function editorFixture(editorType,name,fetchPanel,initialKey) {
  const nodes=new Map(), storage=new Map([['paired-device',initialKey]]), els=new Map(), fonts=[];
  let next=0, undo=0, lookups=0, gate;
  class Node {
    constructor(type) {
      this.id='n:'+ ++next;this.type=type;this.name=type;this.width=100;this.height=100;
      this.x=0;this.y=0;this.opacity=1;this.visible=true;this.fills=[];this.fontName={family:'Inter',style:'Regular'};this.fontSize=12;this.characters='';
      if (['DOCUMENT','PAGE','FRAME','SLIDE','SLIDE_ROW'].includes(type)) this.children=[];
      nodes.set(this.id,this);
    }
    appendChild(child) {
      if (child.parent) child.parent.children=child.parent.children.filter(n=>n!==child);
      child.parent=this;this.children.push(child);
    }
    clone(){const copy=new Node(this.type);copy.name=this.name;this.parent.appendChild(copy);return copy;}
    resize(w,h){this.width=w;this.height=h;}
    remove(){nodes.delete(this.id);this.removed=true;if(this.parent)this.parent.children=this.parent.children.filter(n=>n!==this);}
    loadAsync(){return Promise.resolve();}
    async exportAsync(){return Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001','hex');}
    getStyledTextSegments(){return [{}];}
    insertCharacters(at,text){this.characters=this.characters.slice(0,at)+text+this.characters.slice(at);}
    deleteCharacters(start,end){this.characters=this.characters.slice(0,start)+this.characters.slice(end);}
    getRangeAllFontNames(){return Object.freeze([this.fontName]);}
  }
  const doc=new Node('DOCUMENT'), pg=new Node('PAGE'), row=new Node('SLIDE_ROW');
  doc.name=name;doc.appendChild(pg);pg.selection=[];pg.name='First page';
  if (editorType==='slides') pg.appendChild(row);
  function element(id) {
    if (!els.has(id)) els.set(id,{value:'',hidden:false,disabled:false,appendChild(n){(this.rows ||= []).push(n);},replaceChildren(...nodes){this.rows=nodes;this.textContent=nodes.at(-1);},querySelector(){return element('button');},select(){selectedField=this;},focus(){}});
    return els.get(id);
  }
  let copyAllowed=true,clipboard="",selectedField=null;
  const win={};
  const parent={postMessage:({pluginMessage})=>queueMicrotask(()=>api.ui.onmessage(pluginMessage))};
  const api={editorType,fileKey:name.startsWith('Fixture ')?'Key'+name.slice(-1):null,base64Decode:s=>new Uint8Array(Buffer.from(s,'base64')),root:doc,currentPage:pg,showUI(html){vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],gui);},on(){},viewport:{center:{x:0,y:0},scrollAndZoomIntoView(){}},
    base64Encode:b=>Buffer.from(b).toString('base64'),createImage:b=>({hash:createHash('sha256').update(b).digest('hex')}),
    createFrame:()=>create('FRAME'),createText:()=>create('TEXT'),createRectangle:()=>create('RECTANGLE'),
    createSlide:()=>{const slide=new Node('SLIDE');row.appendChild(slide);return slide;},
    getSlideGrid:()=>[row.children],commitUndo:()=>{undo++;},mixed:Symbol('mixed'),
    getNodeByIdAsync:async id=>{lookups++;if (gate) {const g=gate;gate=null;g.entered=true;await g.wait;}return nodes.get(id);},loadFontAsync:async f=>fonts.push(f),
    clientStorage:{keysAsync:async()=>[...storage.keys()],deleteAsync:async k=>storage.delete(k),getAsync:async k=>storage.get(k),setAsync:async(k,v)=>storage.set(k,v)},
    ui:{postMessage:data=>queueMicrotask(()=>win.onmessage({source:parent,data:{pluginMessage:data}})),resize(){}}
  };
  function create(type){const node=new Node(type);pg.appendChild(node);return node;}
  const gui={document:{getElementById:element,createElement:()=>({style:{},children:[],appendChild(n){this.children.push(n);},setAttribute(k,v){this[k]=v;},select(){selectedField=this;},remove(){}}),body:{appendChild(){}},createTextNode:x=>x,execCommand:()=>{if (copyAllowed && selectedField) clipboard=selectedField.value;return copyAllowed;}},
    window:win,parent,fetch:fetchPanel,crypto:globalThis.crypto,AbortController,setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(),clearTimeout,console};
  vm.runInNewContext(source,{figma:api,__html__:panelHtml,console});
  return {pg,row,fonts,element,holdLookup(){const g={entered:false};g.wait=new Promise(done=>g.release=done);gate=g;return g;},denyCopy(){copyAllowed=false;},get clipboard(){return clipboard;},get lookups(){return lookups;},get undo(){return undo;},async offline(commands) {
    await until(()=>typeof element('apply').onclick==='function');
    element('buffer').value=JSON.stringify(commands);await element('apply').onclick();
    return JSON.parse(element('result').value);
  },async stop(){if(element('toggle').textContent==='Disconnect')await element('toggle').onclick();}};
}
function stdioPeer(env) {
  const child=spawn(process.execPath,[path.join(base,'bridge/client.mjs'),'stdio'],{env,stdio:['pipe','pipe','inherit']});
  const pending=new Map();let id=0;
  createInterface({input:child.stdout}).on('line',line=>{const m=JSON.parse(line);pending.get(m.id)?.(m.result);pending.delete(m.id);});
  return {child,call(method,params={}){return new Promise(resolve=>{pending.set(++id,resolve);child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});}};
}
test('local bridge, actual panel and canvas scripts, simulated editors', {timeout:180000}, async t=>{
  const probe=net.createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port=probe.address().port;await new Promise(resolve=>probe.close(resolve));
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'pd-'));
  // Darwin limits the byte length of a Unix domain socket address.
  const shortState=fs.realpathSync(state).length>80 ? fs.mkdtempSync('/tmp/pd-') : state;
  const env={...process.env,PITCHDOG_STATE:shortState,PITCHDOG_PORT:String(port),NODE_USE_ENV_PROXY:'1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1',ALL_PROXY:'http://127.0.0.1:1',NO_PROXY:''};
  const launch=()=>spawn(process.execPath,[path.join(base,'bridge/server.mjs')],{env,stdio:['ignore','ignore','inherit']});
  let service=launch();
  async function restart() {
    const exited=new Promise(done=>service.once('exit',done));service.kill('SIGKILL');await exited;service=launch();
    await until(async()=>{try{return (await control('/files')).status===200;}catch{return false;}});
  }
  const peers=[],fixtures=[];
  t.after(async()=>{await Promise.all(fixtures.map(f=>f.stop()));peers.forEach(p=>p.child.kill());service.kill();
    fs.rmSync(shortState,{recursive:true,force:true});if(shortState!==state)fs.rmSync(state,{recursive:true,force:true});});
  const socket=path.join(shortState,'agent.sock');
  await until(()=>fs.existsSync(socket) && (fs.statSync(socket).mode&0o777)===0o600);
  function control(route,data={}) {
    return new Promise((resolve,reject)=>{
      const req=http.request({socketPath:socket,path:route,method:'POST',headers:{'content-type':'application/json'}},res=>{
        let s='';res.on('data',c=>s+=c);res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(s)}));
      });req.on('error',reject);req.end(JSON.stringify(data));
    });
  }
  const api=(route,data,key,extra={})=>fetch('http://localhost:'+port+route,{method:'POST',headers:{'content-type':'application/json',Origin:'null',...(key?{Authorization:'Bearer '+key}:{}),...extra},body:JSON.stringify(data)});
  let dropAck=false;
  const assetFetches=new Map();
  const panelFetch=async(url,opts)=>{if (url.endsWith('/asset')) {const {sha}=JSON.parse(opts.body);assetFetches.set(sha,(assetFetches.get(sha)||0)+1);}
    const response=await fetch(url.replace('localhost:47831','localhost:'+port),{...opts,headers:{Origin:'null',...opts.headers}});if (dropAck && url.endsWith('/result') && response.ok) {dropAck=false;throw Error('Lost acknowledgement');}return response;};
  let key,files;
  await t.test('loopback boundaries, one-time pairing, host and origin checks',async()=>{
    assert.equal((fs.statSync(socket).mode&0o777),0o600);
    assert.equal((await api('/connect',{})).status,401);
    assert.equal((await api('/connect',{},null,{Origin:'https://example.org'})).status,403);
    const wrongHost=await new Promise((resolve,reject)=>{
      const request=http.request({hostname:'127.0.0.1',port,path:'/connect',method:'POST',headers:{host:'example.org'}},res=>{res.resume();resolve(res.statusCode);});
      request.on('error',reject);request.end();
    });
    assert.equal(wrongHost,403);
    const opt=await fetch('http://localhost:'+port+'/poll',{method:'OPTIONS',headers:{Origin:'null'}});
    assert.equal(opt.status,204);assert.equal(opt.headers.get('access-control-allow-private-network'),'true');
    const nonce='ab'.repeat(32);
    const knock={nonce,editor:'figma',name:'Requested'};
    const waiting=await (await api('/request-pair',knock)).json();
    assert.equal(waiting.waiting,true);assert.match(waiting.code,/^[2-9A-HJKMNP-TV-Z]{3}-[2-9A-HJKMNP-TV-Z]{3}$/);
    const pending=(await control('/pending')).data.requests;assert.equal(pending.length,1);assert.equal(pending[0].code,undefined);
    // A second request with its own nonce gets a different server-chosen code and stays unapproved.
    const other={nonce:'cd'.repeat(32),editor:'figma',name:'Requested'};
    const otherCode=(await (await api('/request-pair',other)).json()).code;assert.notEqual(otherCode,waiting.code);
    assert.equal((await control('/approve',{id:'ZZZ-ZZZ'})).status,404);
    assert.equal((await control('/approve',{id:waiting.code.toLowerCase().replace('-','')})).data.approved,true);
    assert.equal((await (await api('/request-pair',other)).json()).waiting,true);
    const authorized=await (await api('/request-pair',knock)).json();assert.equal(typeof authorized.key,'string');
    assert.equal((await control('/pending')).data.requests.length,1);
    const {code}=(await control('/pair')).data;
    assert.equal((await api('/pair',{code:'00000000'})).status,403);
    const paired=await api('/pair',{code});assert.equal(paired.status,200);key=(await paired.json()).key;
    assert.equal((await api('/pair',{code})).status,403);
  });
  await t.test('32 panels edit in parallel, enforce capacity and isolate pause',async()=>{
    for (let i=0;i<4;i++) fixtures.push(editorFixture(i%2?'slides':'figma','Fixture '+i,panelFetch,key));
    await until(async()=>((await control('/files')).data.files.length===4));
    files=(await control('/files')).data.files.sort((a,b)=>a.name.localeCompare(b.name));
    assert.equal(new Set(files.map(f=>f.id)).size,4);
    const extra=Array.from({length:28},(_,i)=>editorFixture(i%2?'figma':'slides','Extra '+i,panelFetch,key));
    try {
      await until(async()=>(await control('/files')).data.files.length===32);
      const connected=(await control('/files')).data;
      assert.equal(connected.capacity,32);
      assert.equal((await api('/connect',{name:'overflow',editor:'figma'},key)).status,409);
      const create=(f,i)=>control('/run',{file:f.id,commands:[{op:'create',type:f.editor==='slides'?'SLIDE':'FRAME',props:{name:'Concurrent '+i}},{op:'context'}]});
      const responses=await Promise.all(connected.files.map(create));
      responses.forEach((r,i)=>{assert.ok(r.data.ok,r.data.error);assert.equal(r.data.results[1].file.name,connected.files[i].name);});
      const pausedIndex=connected.files.findIndex(f=>f.name==='Fixture 0');
      const target=connected.files[pausedIndex],button=fixtures[0].element('pause-file');
      await control('/pause',{file:target.id,paused:true});
      await until(()=>button.textContent==='Resume edits');
      const others=await Promise.all(connected.files.filter(f=>f.id!==target.id).map(f=>control('/run',{file:f.id,commands:[{op:'context'}]})));
      assert.ok(others.every(r=>r.data.ok));
      await control('/pause',{file:target.id,paused:false});
      await until(()=>button.textContent==='Pause edits');
    } finally {await Promise.all(extra.map(f=>f.stop()));}
    assert.equal((await control('/run',{file:'missing',commands:[{op:'context'}]})).status,404);
  });
  await t.test('each panel verifies its actual canvas on connect and on demand',async()=>{
    await until(async()=>((await control('/files')).data.files.every(f=>f.lastCheck?.page==='First page')));
    for (const f of fixtures) {
      await until(()=>f.element('latency').textContent?.endsWith(' ms'));
      assert.equal(f.element('check').textContent,'Test connection');
      assert.equal(f.element('status').textContent,'Connected');
    }
    const old=(await control('/files')).data.files.find(f=>f.id===files[0].id).lastCheck.at;
    await fixtures[0].element('check').onclick();
    const checked=(await control('/files')).data.files.find(f=>f.id===files[0].id).lastCheck;
    assert.ok(checked.at>old);
    assert.ok(checked.ms>=1);
  });
  await t.test('two independent stdio agent clients negotiate, discover and edit four files concurrently',async()=>{
    for (const version of ['2025-11-25','2025-03-26']) {
      const p=stdioPeer(env);peers.push(p);
      const init=await p.call('initialize',{protocolVersion:version});assert.equal(init.protocolVersion,version);
      const list=await p.call('tools/list');assert.deepEqual(list.tools.map(t=>t.name).sort(),['pitchdog_edit','pitchdog_files','pitchdog_find','pitchdog_guide','pitchdog_inspect','pitchdog_jobs','pitchdog_media','pitchdog_view']);
      const content=await p.call('tools/call',{name:'pitchdog_files',arguments:{verify:true}});
      const checked=JSON.parse(content.content[0].text).files;assert.equal(checked.length,4);assert.ok(checked.every(f=>f.verified));
    }
    await Promise.all(files.map(async(f,i)=>{
      const commands=[{op:'create',type:i%2?'SLIDE':'FRAME',as:'parent',props:{name:'Work '+i}},
        {op:'create',type:'TEXT',as:'label',parent:'@parent',props:{characters:'File '+i}},
        {op:'read',id:'@label',fields:['characters']}];
      const data=await peers[i%2].call('tools/call',{name:'pitchdog_edit',arguments:{file:f.id,commands,requestId:'first'}});
      assert.equal(data.isError,false);assert.equal(JSON.parse(data.content[0].text).results[2].characters,'File '+i);
      assert.equal(fixtures[i].undo,2);assert.equal(fixtures[i].fonts.length,1);
      const again=await control('/run',{file:f.id,commands,requestId:'first'});assert.equal(again.data.ok,true);assert.equal(fixtures[i].undo,2);
      assert.equal((await control('/run',{file:f.id,commands:[{op:'context'}],requestId:'first'})).status,409);
    }));
  });
  await t.test('multi-file search isolates results and returns exact counts with bounded samples',async()=>{
    const response=await peers[0].call('tools/call',{name:'pitchdog_find',arguments:{where:{type:'TEXT',textContains:'FILE'},fields:['characters'],limit:1}});
    assert.equal(response.isError,false);
    const all=JSON.parse(response.content[0].text).files;
    assert.equal(all.length,4);
    for (const result of all) {
      assert.equal(result.total,1);assert.equal(result.nodes.length,1);
      assert.equal(result.nodes[0].characters,'File '+result.name.slice(-1));
    }
    const limited=await peers[0].call('tools/call',{name:'pitchdog_find',arguments:{files:[files[0].id,'closed-id'],where:{type:'TEXT'},limit:0}});
    const items=JSON.parse(limited.content[0].text).files;
    assert.equal(items[0].total,1);assert.deepEqual(items[0].nodes,[]);assert.ok(items[1].error);
  });
  await t.test('bulk edits preview without writes, guard membership and values, verify, and selectively revert',async()=>{
    const file=files[0].id, call=async(...commands)=>(await control('/run',{file,commands})).data;
    const root=(await call({op:'create',type:'FRAME'})).results[0].id;
    const create={op:'create',parent:root,type:'RECTANGLE',props:{name:'Marker',opacity:1}};
    const added=await call(create,create);const ids=added.results.map(n=>n.id);
    const spec={op:'plan',root,where:{type:'RECTANGLE'},change:{opacity:0.5}};
    const initial=await call(spec);const id=initial.results[0].id;
    assert.equal(initial.results[0].changed,2);
    const probe=()=>call({op:'query',root,where:{type:'RECTANGLE'},fields:['opacity']});
    assert.deepEqual((await probe()).results[0].nodes.map(n=>n.opacity),[1,1]);
    const extra=(await call(create)).results[0];
    assert.equal((await call({op:'apply',id})).ok,false);
    await call({op:'delete',id:extra.id});
    await call({op:'update',id:ids[1],props:{opacity:0.8}});
    assert.equal((await call({op:'apply',id})).ok,false);
    assert.equal((await probe()).results[0].nodes[0].opacity,1);
    await call({op:'update',id:ids[1],props:{opacity:1}});
    assert.equal((await call({op:'apply',id,expectCount:3})).ok,false);
    assert.equal((await call({op:'apply',id,expectCount:2})).results[0].changed,2);
    assert.ok((await call({op:'apply',id})).results[0].repeated);
    await call({op:'update',id:ids[1],props:{opacity:0.75}});
    assert.equal((await call({op:'revert',id})).ok,false);
    assert.deepEqual((await probe()).results[0].nodes.map(n=>n.opacity),[0.5,0.75]);
    await call({op:'update',id:ids[1],props:{opacity:0.5,name:'Human rename'}});
    const panel=fixtures[0];await panel.element('revert').onclick();
    assert.equal(panel.element('history-title').textContent,'Opacity restored');
    const after=(await probe()).results[0].nodes;
    assert.deepEqual(after.map(n=>n.opacity),[1,1]);assert.equal(after[1].name,'Human rename');
    assert.equal((await call({op:'revert',id})).results[0].repeated,true);
    assert.equal((await call({...spec,where:{typo:'RECTANGLE'}})).ok,false);
    assert.equal((await call({...spec,where:{}})).ok,false);
    assert.equal((await call({...spec,change:{opacity:1,name:'Oops'}})).ok,false);
  });
  await t.test('failed setter restores earlier targets and keeps the plan retryable',async()=>{
    const call=async(...commands)=>(await control('/run',{file:files[2].id,commands})).data;
    const root=(await call({op:'create',type:'FRAME',as:'f'},{op:'create',type:'RECTANGLE',parent:'@f'},{op:'create',type:'RECTANGLE',parent:'@f'})).results[0].id;
    const rects=fixtures[2].pg.children.find(n=>n.id===root).children;
    const id=(await call({op:'plan',root,where:{type:'RECTANGLE'},change:{opacity:0.25}})).results[0].id;
    Object.defineProperty(rects[1],'opacity',{configurable:true,get:()=>1,set:()=>{throw Error('Simulated write failure');}});
    const failed=await call({op:'apply',id});assert.equal(failed.ok,false);
    assert.equal(rects[0].opacity,1);assert.equal(rects[1].opacity,1);
    Object.defineProperty(rects[1],'opacity',{configurable:true,writable:true,value:1});
    assert.equal((await call({op:'apply',id})).ok,true);assert.equal(rects[1].opacity,0.25);
  });
  await t.test('Slides copy edits preserve surrounding text and protect mixed styles',async()=>{
    const call=async(...commands)=>(await control('/run',{file:files[1].id,commands})).data;
    const root=(await call({op:'create',type:'SLIDE',as:'s'},{op:'create',type:'TEXT',parent:'@s',props:{characters:'Day one / Day two'}})).results[0].id;
    const node=fixtures[1].row.children.find(n=>n.id===root).children[0];
    const spec={op:'plan',root,where:{type:'TEXT',textContains:'day'},change:{replaceText:{from:'Day',to:'Week'}}};
    const r=await call({...spec,as:'p'},{op:'apply',id:'@p',expectCount:1});assert.equal(r.ok,true);
    assert.equal(node.characters,'Week one / Week two');
    await call({op:'revert',id:r.results[0].id});assert.equal(node.characters,'Day one / Day two');
    node.getStyledTextSegments=()=>[{},{}];
    assert.equal((await call(spec)).ok,false);
  });
  await t.test('selected-scope previews can be inspected, recovered and retried 100 times',async()=>{
    const call=async(...commands)=>(await control('/run',{file:files[3].id,commands})).data;
    const made=await call({op:'create',type:'SLIDE',as:'deck'},{op:'create',type:'RECTANGLE',parent:'@deck',as:'shape'},{op:'select',ids:['@deck']});
    const root=made.results[0].id;
    const plan=await call({op:'plan',root:'$selection',where:{type:'RECTANGLE'},change:{visible:false}});
    const id=plan.results[0].id;
    assert.equal(plan.results[0].root.id,root);
    const diffs=await call({op:'inspectPlan',id,limit:1},{op:'history'});
    assert.equal(diffs.results[0].changes[0].before,true);assert.equal(diffs.results[0].changes[0].after,false);
    assert.equal(diffs.results[1][0].id,id);
    const undo=fixtures[3].undo;
    const repeated=await call(...Array.from({length:100},()=>({op:'apply',id})));
    assert.equal(repeated.ok,true);assert.equal(repeated.results.filter(r=>r.repeated).length,99);
    assert.equal(fixtures[3].undo,undo+1);
    assert.equal((await call({op:'revert',id})).ok,true);
    assert.equal((await call({op:'query',root:'$selection',where:{type:'RECTANGLE'},fields:['visible']})).results[0].nodes[0].visible,true);
  });
  await t.test('parallel same-file requests serialize, stale writes fail, and bad creates clean up',async()=>{
    const target=files[0].id;
    const call=(commands)=>control('/run',{file:target,commands});
    const created=await call([{op:'create',type:'RECTANGLE',props:{name:'start'}}]);const id=created.data.results[0].id;
    const writes=await Promise.all(['A','B'].map(name=>call([{op:'update',id,expect:{name:'start'},props:{name}}])));
    assert.deepEqual(writes.map(x=>x.data.ok).sort(),[false,true]);
    const textNode=fixtures[0].pg.children.find(n=>n.name==='Work 0').children[0];
    const textUpdate=await call([{op:'update',id:textNode.id,props:{characters:'Edited'}}]);assert.equal(textUpdate.data.ok,true);
    const beforeLookups=fixtures[0].lookups, beforeFonts=fixtures[0].fonts.length;
    const repeated=await call(Array.from({length:100},(_,i)=>({op:'update',id:textNode.id,props:{characters:'Label '+i}})));
    assert.equal(repeated.data.ok,true);assert.equal(textNode.characters,'Label 99');
    assert.equal(fixtures[0].lookups-beforeLookups,1);
    assert.equal(fixtures[0].fonts.length,beforeFonts);
    const afterDelete=await call([{op:'create',type:'FRAME',as:'temp'},{op:'delete',id:'@temp'},{op:'read',id:'@temp'}]);
    assert.equal(afterDelete.data.failedIndex,2);
    const count=fixtures[0].pg.children.length;
    const bad=await call([{op:'create',type:'FRAME',props:{bogus:true}}]);assert.equal(bad.data.failedIndex,0);assert.equal(fixtures[0].pg.children.length,count);
    const reads=await Promise.all(Array.from({length:12},()=>call([{op:'read',id}])));assert.ok(reads.every(x=>x.data.ok));
  });
  await t.test('CLI tolerates dead proxy variables and file list is available on the private socket',()=>{
    const out=execFileSync(process.execPath,[path.join(base,'bridge/client.mjs'),'files'],{env});
    assert.equal(JSON.parse(out).files.length,4);
  });
  await t.test('100-command batches on four files stay isolated under load',async()=>{
    const latencies=[];
    for(let round=0;round<12;round++) {
      await Promise.all(files.map(async(f,i)=>{
        const start=performance.now();
        const result=(await control('/run',{file:f.id,commands:Array.from({length:100},()=>({op:'context'}))})).data;
        assert.equal(result.results.length,100);assert.ok(result.results.every(r=>r.file.name==='Fixture '+i));latencies.push(performance.now()-start);
      }));
    }
    latencies.sort((a,b)=>a-b);
    t.diagnostic('Simulated editors, 4,800 context reads in 48 batches. Batch median '+latencies[24].toFixed(1)+' ms, p95 '+latencies[45].toFixed(1)+' ms.');
  });
  await t.test('copy target pins the live file, page and selected layer IDs and supports manual copy',async()=>{
    const panel=fixtures[2], f=files[2], commands=[{op:'create',type:'FRAME',as:'card',props:{name:'Handoff card'}},{op:'select',ids:['@card']}];
    const result=await control('/run',{file:f.id,commands});
    const frame=result.data.results[0];
    await panel.element('target').onclick();
    const copied=JSON.parse(panel.clipboard.split('\n')[1]);
    assert.equal(copied.file,f.id);assert.equal(copied.fileName,f.name);
    assert.equal(copied.page.id,panel.pg.id);assert.deepEqual(copied.selection,[frame]);
    assert.equal(panel.element('target-manual').hidden,true);
    panel.denyCopy();
    await panel.element('target').onclick();
    assert.equal(panel.element('target-manual').hidden,false);assert.equal(panel.element('target-text').value,panel.clipboard);
    await control('/run',{file:f.id,commands:[{op:'select',ids:[]},{op:'delete',id:frame.id}]});
  });
  await t.test('panel reviews earlier previews, pages differences, catches stale values and selectively reverts',async()=>{
    const panel=fixtures[1],el=panel.element;
    const call=async(...commands)=>(await control('/run',{file:files[1].id,commands})).data;
    const made=await call({op:'create',type:'SLIDE',as:'s'},...Array.from({length:5},(_,i)=>({op:'create',parent:'@s',type:'RECTANGLE',props:{name:'Shape '+i}})));
    const root=made.results[0].id, ids=made.results.slice(1).map(n=>n.id);
    const spec={op:'plan',root,where:{type:'RECTANGLE'},change:{opacity:0.25}};
    const first=(await call(spec)).results[0].id;
    await call({...spec,change:{visible:false}});
    assert.equal(el('review').hidden,false);
    el('review').open=true;el('review').ontoggle();
    await until(()=>el('review-do').textContent==='Apply to 5 layers');
    el('review-choice').value=first;await el('review-choice').onchange();
    assert.match(el('review-diffs').textContent,/Shape 0/);assert.equal(el('previous').disabled,true);
    await el('next').onclick();assert.equal(el('review-count').textContent,'4–5 of 5 changed layers');assert.match(el('review-diffs').textContent,/Shape 4/);
    assert.equal(el('next').disabled,true);
    await call({op:'update',id:ids[4],props:{opacity:0.75}});
    await el('review-do').onclick();assert.match(el('review-message').textContent,/Conflict/);
    assert.equal((await call({op:'read',id:ids[0],fields:['opacity']})).results[0].opacity,1);
    await call({op:'update',id:ids[4],props:{opacity:1}});
    await el('review-do').onclick();assert.equal(el('review-do').textContent,'Revert 5 layers');
    assert.equal((await call({op:'read',id:ids[0],fields:['opacity']})).results[0].opacity,0.25);
    await call({op:'update',id:ids[0],props:{name:'Keep this rename'}});
    await el('review-do').onclick();assert.equal(el('review-do').hidden,true);
    const read=(await call({op:'read',id:ids[0],fields:['opacity']})).results[0];
    assert.equal(read.name,'Keep this rename');assert.equal(read.opacity,1);
    el('review').open=false;el('review').ontoggle();
    await call({op:'delete',id:root});
  });
  await t.test('two agent clients inspect explicit files and refuse duplicate targets or file-specific roots',async()=>{
    const targets=files.slice(0,2).map(f=>f.id);
    const inspect=(client,args)=>client.call('tools/call',{name:'pitchdog_inspect',arguments:args});
    for (const client of peers) {
      const r=await inspect(client,{files:targets,op:'handoff',options:{root:'$page',limit:2}});
      assert.equal(r.isError,false);
      assert.deepEqual(JSON.parse(r.content[0].text).files.map(f=>f.id),targets);
    }
    const partial=await inspect(peers[0],{files:[targets[0],'missing-target'],op:'handoff',options:{root:'$page',limit:0}});
    assert.ok(partial.isError);const rows=JSON.parse(partial.content[0].text).files;assert.ok(rows[0].result);assert.match(rows[1].error,/disconnected/i);
    assert.ok((await inspect(peers[0],{files:[targets[0],targets[0]],op:'handoff'})).isError);
    assert.ok((await inspect(peers[0],{files:targets,op:'handoff',options:{root:'n:1'}})).isError);
  });
  await t.test('CLI snapshots span pages, compare offline by stable IDs, reject overwrites and enforce audit exit codes',async()=>{
    const file=files[0].id;
    const cli=(...args)=>new Promise((resolve,reject)=>execFile(process.execPath,[path.join(base,'bridge/client.mjs'),...args],{env},(err,out)=>err?reject(err):resolve(JSON.parse(out))));
    const call=async commands=>(await control('/run',{file,commands})).data.results;
    const [root]=await call([{op:'create',type:'FRAME'}]);
    let last;
    for (let i=0;i<3;i++) last=(await call(Array.from({length:75},()=>({op:'create',parent:root.id,type:'RECTANGLE'}))))[0];
    const first=path.join(shortState,'first.json'),second=path.join(shortState,'second.json');
    assert.equal((await cli('snapshot',file,root.id,first)).layers,226);
    await assert.rejects(cli('snapshot',file,root.id,first));
    await call([{op:'update',id:last.id,props:{name:'Changed'}}]);
    await cli('snapshot',file,root.id,second);
    const diff=await cli('diff',first,second);assert.deepEqual(diff.changed,[{id:last.id,name:'Changed',properties:[{field:'name',before:'RECTANGLE',after:'Changed'}]}]);
    const options=JSON.stringify({root:root.id,rules:[{kind:'component',where:{name:'Changed'},key:'unavailable'}]});
    await assert.rejects(cli('audit',file,options),err=>err.code===2);
  });

  await t.test('clipboard mode keeps the command draft and separates the latest result',async()=>{
    const panel=fixtures[0], el=panel.element;
    const raw='[{"op":"context"}]';el('buffer').value=raw;
    await el('buffer').onkeydown({key:'Enter',metaKey:true,preventDefault(){}});
    assert.equal(el('buffer').value,raw);assert.equal(el('output').hidden,false);
    assert.ok(JSON.parse(el('result').value).results[0].file);
    el('buffer').value='{"code":"12345678"}';await el('apply').onclick();
    assert.equal(el('output').hidden,true);assert.match(el('note').textContent,/Pair this Mac/);
  });
  await t.test('pause holds one file, jobs identify their owner, cancel writes nothing, and another file keeps running',async()=>{
    const panel=fixtures[0], f=files[0];
    await panel.element('pause-file').onclick();
    assert.equal(panel.element('pause-file').textContent,'Resume edits');
    const query=await control('/run',{file:'name:'+f.name,commands:[{op:'create',type:'RECTANGLE'}],detach:true,actor:'Layout chat'});
    const receipt=query.data;assert.equal(receipt.state,'queued');
    const listing=await peers[0].call('tools/call',{name:'pitchdog_jobs',arguments:{action:'list',file:f.id}});
    assert.ok(JSON.parse(listing.content[0].text).jobs.some(j=>j.id===receipt.id && j.actor==='Layout chat'));
    const count=panel.pg.children.length;
    assert.equal((await control('/run',{file:files[1].id,commands:[{op:'context'}]})).data.ok,true);
    const cancel=await control('/cancel',{id:receipt.id});assert.equal(cancel.data.state,'cancelled');
    await panel.element('pause-file').onclick();assert.equal(panel.pg.children.length,count);
    const same=await control('/run',{file:f.id,requestId:receipt.requestId,commands:[{op:'create',type:'RECTANGLE'}]});assert.equal(same.status,409);
  });
  await t.test('200 script runs share one attachment transfer, preserve UTF-8, and resolve the correct branch URL',async()=>{
    const raw=Buffer.alloc(128*1024,37),program=Buffer.from("return [bridge.file('logo').length,bridge.file('logo')[0],args,'Café 50% 🐕',figma.root.name]");
    const stage=async b=>{const sha=createHash('sha256').update(b).digest('hex');assert.ok((await control('/asset',{sha,base64:b.toString('base64')})).data.present);return sha;};
    const source=await stage(program),asset=await stage(raw);
    const target='https://www.figma.com/design/MainFile/branch/Key0/Title?node-id=1-2';
    const baseline=assetFetches.get(asset) || 0;
    for (let i=0;i<200;i++) {
      const commands=[{op:'script',source,attachments:{logo:asset},args:i}];
      const result=await control('/run',{file:target,commands});
      assert.deepEqual(result.data.results?.[0],[128*1024,37,i,'Café 50% 🐕','Fixture 0'],result.data.error);
    }
    assert.equal(assetFetches.get(asset)-baseline,1);
    assert.equal((await control('/run',{file:'https://www.figma.com/design/OtherKey/No',commands:[{op:'context'}]})).status,404);
    const missing='1'.repeat(64);
    assert.equal((await control('/asset',{sha:missing,base64:'QQ=='})).data.error,'Asset content does not match its ID');
    assert.ok((await control('/run',{file:target,commands:[{op:'script',source:missing}]})).status>=400);
    t.diagnostic('200 uses of one 128 KiB attachment: one helper-to-panel transfer, 174,764 base64 bytes.');
  });
  await t.test('CLI project target, script attachment, durable lookup and diagnosis use the installed entry point',async()=>{
    const project=fs.mkdtempSync(path.join(os.tmpdir(),'pitchdog-cli-'));
    const cli=async(...args)=>new Promise((resolve,reject)=>{
      execFile(process.execPath,[path.join(base,'bridge/client.mjs'),...args],{cwd:project,env},(err,out)=>err?reject(err):resolve(out));
    });
    try {
      await cli('pin',files[0].id);
      assert.equal(JSON.parse(fs.readFileSync(path.join(project,'.figma-bridge.json'))).key,'Key0');
      fs.writeFileSync(path.join(project,'logo.bin'),Buffer.from([3,4]));
      fs.writeFileSync(path.join(project,'probe.js'),"return {name:figma.root.name,last:bridge.file('mark')[1],arg:args[0]};");
      const result=JSON.parse(await cli('script','.','probe.js','--attach','mark=logo.bin','--args','[9]','--as','Art chat','--detach'));
      await until(async()=>JSON.parse(await cli('job',result.id)).state==='finished');
      const answer=JSON.parse(await cli('job',result.id));assert.equal(answer.actor,'Art chat');assert.deepEqual(answer.result.results[0],{name:'Fixture 0',last:4,arg:9});
      assert.ok(JSON.parse(await cli('doctor')).ok);
    } finally {fs.rmSync(project,{recursive:true,force:true});}
  });
  await t.test('panel activity cancels only its own queued job; diagnosis identifies a paused canvas',async()=>{
    const el=fixtures[0].element, file=files[0].id;
    await el('pause-file').onclick();
    try {
      const item=(await control('/run',{file,detach:true,actor:'Activity drawer',commands:[{op:'create',type:'TEXT'}]})).data;
      const report=(await control('/doctor')).data.files;assert.equal(report.find(f=>f.id===file).health,'paused');
      el('job-drawer').open=true;await el('job-drawer').ontoggle();
      const row=el('job-list').rows.find(r=>r.children[0].textContent.startsWith('Activity drawer · queued'));
      assert.ok(row);assert.equal(row.children[1].textContent,'Cancel');await row.children[1].onclick();
      assert.equal((await control('/job',{id:item.id})).data.state,'cancelled');
      const search=await peers[0].call('tools/call',{name:'pitchdog_find',arguments:{files:['key:Key1'],limit:0}});assert.equal(JSON.parse(search.content[0].text).files[0].file,files[1].id);
    } finally {el('job-drawer').open=false;await el('job-drawer').ontoggle();await el('pause-file').onclick();}
  });
  await t.test('a large detached script result survives a restart and a duplicate delivery',async()=>{
    const bytes=Buffer.from("return 'z'.repeat(1200000)"),sha=createHash('sha256').update(bytes).digest('hex');
    await control('/asset',{sha,base64:bytes.toString('base64')});
    const job={file:files[0].id,commands:[{op:'script',source:sha}],requestId:'large-spooled'};
    const receipt=(await control('/run',{...job,detach:true})).data;
    await until(async()=>(await control('/job',{id:receipt.id})).data.state==='finished');
    await restart();
    assert.equal((await control('/job',{id:receipt.id})).data.result.results[0].length,1200000);
    assert.equal((await control('/run',job)).data.results[0].length,1200000);
  });
  await t.test('the running edit survives a helper crash, queued work cancels, and a lost acknowledgement is idempotent',async()=>{
    const panel=fixtures[0], file=files[0].id;
    const node=(await control('/run',{file,commands:[{op:'create',type:'RECTANGLE'}]})).data.results[0].id;
    const gate=panel.holdLookup();
    const requestId='held-through-helper-crash';
    const command={op:'clone',id:node,props:{name:'Exactly one recovered clone'}};
    const caller=new Promise((resolve,reject)=>{
      execFile(process.execPath,[path.join(base,'bridge/client.mjs'),'run',file,JSON.stringify([command]),requestId],{env},(err,out)=>err?reject(err):resolve(JSON.parse(out)));
    });
    await until(()=>gate.entered);
    const queued=(await control('/run',{file,detach:true,commands:[{op:'create',type:'RECTANGLE'}]})).data;
    const running=(await control('/files')).data.files.find(f=>f.id===file).current;
    assert.equal(running.requestId,requestId);
    await restart();
    try {
      const restored=(await control('/job',{id:running.id})).data;
      assert.equal(restored.state,'running');
      assert.equal((await control('/job',{id:queued.id})).data.state,'cancelled');
      assert.equal((await control('/cancel',{id:running.id})).status,409);
      const other=(await control('/run',{file:files[1].id,commands:[{op:'context'}]})).data;
      assert.ok(other.ok);
    } finally {gate.release();}
    const answer=await caller;
    assert.ok(answer.ok,answer.error);
    assert.equal(panel.pg.children.filter(n=>n.name==='Exactly one recovered clone').length,1);
    assert.deepEqual((await control('/run',{file,requestId,commands:[command]})).data,answer);
    dropAck=true;
    const replayKey='acknowledgement-lost';
    const next=await control('/run',{file,requestId:replayKey,commands:[command]});
    assert.ok(next.data.ok);await until(()=>!dropAck);
    await restart();
    assert.deepEqual((await control('/run',{file,requestId:replayKey,commands:[command]})).data,next.data);
    assert.equal(panel.pg.children.filter(n=>n.name==='Exactly one recovered clone').length,2);
  });
  await t.test('idle panels resume on the same target after abrupt helper restarts',async()=>{
    const trials=Number(process.env.PITCHDOG_CRASH_TRIALS || 3),times=[];
    assert.ok(Number.isInteger(trials) && trials>0 && trials<=200);
    for (let i=0;i<trials;i++) {
      const start=performance.now();
      await restart();
      const result=(await control('/run',{file:files[0].id,requestId:'crash-trial-'+i,commands:[{op:'context'}]})).data;
      assert.equal(result.results[0].file.name,'Fixture 0');
      times.push(performance.now()-start);
    }
    times.sort((a,b)=>a-b);
    t.diagnostic(trials+' abrupt helper restarts, kill to first confirmed job: median '+times[Math.floor(trials/2)].toFixed(1)+' ms, p95 '+times[Math.ceil(trials*.95)-1].toFixed(1)+' ms, max '+times.at(-1).toFixed(1)+' ms.');
  });
  await t.test('100 hardlinked stills make one streamed batch, and retrying the same ID does not duplicate layers',async()=>{
    const peer=stdioPeer(env);peers.push(peer);
    const items=Array.from({length:100},(_,i)=>{
      const original=path.join(shortState,'original-'+i+'.gif'),link=path.join(shortState,'linked-'+i+'.gif');
      fs.writeFileSync(original,Buffer.concat([Buffer.from('GIF89a'),Buffer.from([2,0,3,0,0,i])]));
      fs.linkSync(original,link);
      return {path:link,mode:'frame'};
    });
    const args={file:files[2].id,items,requestId:'hardlink-batch'};
    const run=async()=>JSON.parse((await peer.call('tools/call',{name:'pitchdog_media',arguments:args})).content[0].text);
    const placed=await run();assert.equal(placed.ok,true,placed.error);
    assert.equal(placed.results.length,100);
    assert.equal(new Set(placed.results.map(n=>n.id)).size,100);
    assert.equal(new Set(placed.results.map(n=>[n.bounds.x,n.bounds.y].join(','))).size,100);
    assert.deepEqual((await run()).results,placed.results);
  });
  await t.test('Slides proof files are scoped to the job, deduplicated and private',async()=>{
    const file=files[1].id;
    const result=(await control('/run',{file,commands:[
      {op:'create',type:'SLIDE',as:'one'},{op:'create',type:'SLIDE',as:'two'},
      {op:'create',type:'RECTANGLE',parent:'@one',as:'box'},{op:'move',id:'@box',parent:'@two'}
    ]})).data;
    assert.ok(result.ok,result.error);
    assert.deepEqual(result.proofs?.map(p=>p.id),result.results.slice(0,2).map(s=>s.id),JSON.stringify(result.proofErrors));
    for (const proof of result.proofs) {
      assert.equal(path.dirname(proof.path),path.join(shortState,'proofs'));
      assert.equal(fs.statSync(proof.path).mode&0o777,0o600);
    }
  });
  await t.test('a pause and resume between polls immediately reconcile a stale panel cursor',async()=>{
    const s=await (await api('/connect',{name:'Between polls',editor:'figma',protocol:4,version:'7.0.0'},key)).json();
    try {
      await control('/pause',{file:s.id,paused:true});
      await control('/pause',{file:s.id,paused:false});
      const old=await control('/run',{file:s.id,commands:[{op:'switchPosters',show:'stills'}]});
      assert.equal(old.status,409);assert.match(old.data.error,/7\.1/);
      const packet=await (await api('/poll',{...s,pauseRevision:0},key)).json();
      assert.equal(packet.pauseRevision,2);assert.equal(packet.paused,false);
      assert.equal(packet.retryMs,undefined);
    } finally {await api('/disconnect',s,key);}
  });
  await t.test('unacknowledged offers are retried and a late offer cannot start the same edit twice',async()=>{
    const s=await (await api('/connect',{name:'Offer fixture',editor:'figma',protocol:3},key)).json();
    try {
      const r=(await control('/run',{file:s.id,detach:true,commands:[{op:'create',type:'FRAME'}]})).data;
      const first=(await (await api('/poll',s,key)).json()).job;
      const second=(await (await api('/poll',s,key)).json()).job;
      assert.equal(first.id,second.id);assert.notEqual(first.offer,second.offer);
      const ack=async j=>(await (await api('/ack',{...s,jobId:j.id,offer:j.offer},key)).json()).go;
      assert.equal(await ack(first),false);assert.equal(await ack(second),true);
      assert.equal((await control('/job',{id:r.id})).data.state,'running');
      const payload={...s,jobId:r.id,result:{ok:true,results:['finished']}};
      assert.equal((await api('/result',payload,key)).status,200);assert.equal((await api('/result',payload,key)).status,200);
      assert.equal((await control('/job',{id:r.id})).data.result.results[0],'finished');
    } finally {await api('/disconnect',s,key);}
  });
  await t.test('history survives a reopened file and expired results, with search, pagination and file isolation',async()=>{
    const setup={name:'History file',fileKey:'Timeline',editor:'figma',protocol:3};
    const connect=async()=>(await (await api('/connect',setup,key)).json());
    let session=await connect();
    try {
      await control('/pause',{file:session.id,paused:true});
      const receipts=[];
      for (let i=0;i<3;i++) {
        const r=(await control('/run',{file:session.id,label:'December notes '+i,actor:'Copy chat',detach:true,commands:[{op:'create',type:'TEXT'}]})).data;
        await control('/cancel',{id:r.id});receipts.push(r.id);
      }
      await api('/disconnect',session,key);session=await connect();
      const page=await (await api('/activity',{...session,search:'December',limit:2},key)).json();
      assert.equal(page.total,3);assert.equal(page.jobs.length,2);
      const last=(await control('/history',{file:session.id,search:'Copy chat',offset:2,limit:2})).data;
      assert.equal(last.jobs.length,1);assert.deepEqual(new Set([...page.jobs,...last.jobs].map(j=>j.id)),new Set(receipts));
      const other=(await control('/history',{file:files[0].id,search:'December notes'})).data;
      assert.equal(other.total,0);
      // Model regular receipt expiry in the isolated state directory without sleeping for 15 minutes.
      const pathToReceipt=path.join(shortState,'receipts',receipts[0]);
      const receipt=JSON.parse(fs.readFileSync(pathToReceipt));receipt.until=Date.now()-10;
      fs.writeFileSync(pathToReceipt,JSON.stringify(receipt));await restart();
      const timeline=(await control('/history',{file:session.id,search:'December notes'})).data;
      assert.equal(timeline.jobs.find(j=>j.id===receipt.id).resultAvailable,false);
      assert.equal((await control('/job',{id:receipt.id})).status,404);
    } finally {await api('/disconnect',session,key);}
  });
  await t.test('disconnect releases a slot; stale handles fail; offline edits need no networking',async()=>{
    const old=files[3].id;await fixtures[3].stop();
    await until(async()=>((await control('/files')).data.files.length===3));
    assert.equal((await control('/run',{file:old,commands:[{op:'context'}]})).status,404);
    const replacement=await api('/connect',{editor:'slides',name:'replacement'},key);assert.equal(replacement.status,200);
    const fresh=await replacement.json();assert.notEqual(fresh.id,old);
    assert.equal((await api('/poll',{...fresh,secret:'wrong'},key)).status,410);
    await api('/disconnect',fresh,key);
    let calls=0;const offline=editorFixture('slides','Offline',()=>{calls++;throw Error('network unavailable')});
    const result=await offline.offline([{op:'create',type:'SLIDE',as:'s'},{op:'create',type:'TEXT',parent:'@s',props:{characters:'Offline'}}]);
    assert.equal(result.ok,true);assert.equal(offline.row.children[0].children[0].characters,'Offline');assert.ok(calls>=1);
  });
});
