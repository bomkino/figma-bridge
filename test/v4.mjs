import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import fs from 'node:fs';

const source=fs.readFileSync(new URL('../plugin/code.js',import.meta.url),'utf8');
const solid={type:'SOLID',color:{r:0.5,g:0,b:0}};
function canvasFixture() {
  const doc={type:'DOCUMENT',id:'doc',name:'Scratch'}, nodes=new Map(),saved=new Map(), listeners=new Map();
  let next=0,reads=0,time=Date.now();
  function make(type,name,parent) {
    const n={id:'n:'+ ++next,type,name,parent,width:32,height:32,x:0,y:0,opacity:1,fills:[],
      async exportAsync(){return Uint8Array.of(137,80,78,71,Math.round(100*(this.children?.[0]?.opacity ?? 1)));}};
    if (['PAGE','FRAME','INSTANCE','COMPONENT','SLIDE'].includes(type)) n.children=[];
    parent?.children?.push(n);nodes.set(n.id,n);
    return n;
  }
  const page=make('PAGE','Page',doc);
  Object.assign(page,{selection:[],loadAsync:async()=>{},on:(key,cb)=>listeners.set(key,cb),off:(key)=>listeners.delete(key)});
  const root=make('FRAME','Card',page);page.selection=[root];doc.children=[page];
  let api,messages;
  async function open(fileKey='key-one',editorType='figma') {
    messages=[];
    let ready;
    const shown=new Promise(done=>ready=done);
    api={fileKey,editorType,root:doc,currentPage:page,mixed:Symbol(),showUI:ready,commitUndo(){},
      ui:{postMessage:m=>messages.push(m)},on:(k,cb)=>listeners.set(k,cb),
      viewport:{scrollAndZoomIntoView(){}},getNodeByIdAsync:async id=>{reads++;return nodes.get(id);},
      clientStorage:{keysAsync:async()=>[...saved.keys()],setAsync:async(k,v)=>saved.set(k,structuredClone(v)),
        getAsync:async k=>structuredClone(saved.get(k)),deleteAsync:async k=>saved.delete(k)},
      base64Encode:bytes=>Buffer.from(bytes).toString('base64'),loadFontAsync:async()=>{},
      variables:{getLocalVariablesAsync:async()=>[{id:'var:1',key:'vk',name:'Brand',resolvedType:'COLOR',variableCollectionId:'col'}],
        getLocalVariableCollectionsAsync:async()=>[{id:'col',key:'ck',name:'Palette',modes:[{modeId:'light',name:'Light'}],defaultModeId:'light'}]},
      createSticky:()=>Object.assign(make('STICKY','Note',page),{text:{fontName:{family:'Inter',style:'Regular'}}}),
      createConnector:()=>make('CONNECTOR','Link',page)};
    vm.runInNewContext(source,{figma:api,__html__:'/* BRIDGE_BOOT */ null',console,Date:class extends Date {static now(){return time;}}});
    await shown;
  }
  async function raw(...commands) {
    const request=String(Math.random());
    await api.ui.onmessage({type:'run',commands,request});
    return JSON.parse(JSON.stringify(messages.find(m=>m.type==='result' && m.request===request).result));
  }
  async function run(...commands) {
    const reply=await raw(...commands);assert.ok(reply.ok,reply.error);return reply.results;
  }
  return {open,raw,run,page,root,make,saved,listeners,send:msg=>api.ui.onmessage(msg),reads:()=>reads,
    advance:ms=>{time+=ms;}};
}

test('exact-key receipts persist for six days, survive a rename, block stale layers, and revert unaffected IDs',async()=>{
  const f=canvasFixture();await f.open();
  const a=f.make('RECTANGLE','A',f.root), b=f.make('RECTANGLE','B',f.root);
  const [plan]=await f.run({op:'plan',root:f.root.id,where:{type:'RECTANGLE'},change:{opacity:0.25},visual:true});
  const [applied]=await f.run({op:'apply',id:plan.id});assert.equal(applied.warning,undefined);
  f.advance(6*86400000);f.root.name='Renamed';await f.open('other-key');
  assert.equal((await f.raw({op:'revert',id:plan.id})).ok,false);
  await f.open();
  const reads=f.reads();
  const [details]=await f.run({op:'inspectPlan',id:plan.id,visual:true});
  assert.equal(f.reads(),reads);assert.equal(details.changes.length,2);assert.notEqual(details.visual.before.png,details.visual.after.png);
  b.opacity=0.9;
  assert.match((await f.raw({op:'revert',id:plan.id})).error,/Conflict/);assert.equal(a.opacity,0.25);
  const [partial]=await f.run({op:'revert',id:plan.id,ids:[a.id]});
  assert.equal(partial.state,'partiallyReverted');assert.equal(a.opacity,1);assert.equal(b.opacity,0.9);
  await f.open();
  assert.ok((await f.run({op:'revert',id:plan.id,ids:[a.id]}))[0].repeated);
  b.opacity=0.25;assert.equal((await f.run({op:'revert',id:plan.id}))[0].state,'reverted');
  f.advance(86400001);await f.open();assert.equal((await f.run({op:'history'}))[0].length,0);
});

test('keyless files report session-only recovery and interrupted receipts cannot write',async()=>{
  const f=canvasFixture();await f.open(null);
  f.make('RECTANGLE','A',f.root);
  const command={op:'plan',root:f.root.id,where:{type:'RECTANGLE'},change:{opacity:0.5}};
  const [p]=await f.run(command);assert.match((await f.run({op:'apply',id:p.id}))[0].warning,/file key/);
  await f.open();assert.equal((await f.run({op:'history'}))[0].length,0);
  const [q]=await f.run({...command,change:{opacity:0.25}});await f.run({op:'apply',id:q.id});
  const [key]=f.saved.keys();f.saved.get(key).state='interrupted';await f.open();
  assert.match((await f.raw({op:'revert',id:q.id})).error,/interrupted/);
});

test('audit identifies token, exact component, mode and numeric binding failures and untested rules',async()=>{
  const f=canvasFixture();await f.open();
  const good=f.make('INSTANCE','Button',f.root),fake=f.make('FRAME','Button',f.root);
  const wrong=f.make('INSTANCE','Button',f.root);
  good.getMainComponentAsync=async()=>({id:'c',key:'brand',name:'Button'});
  wrong.getMainComponentAsync=async()=>({id:'x',key:'other',name:'Button'});
  for (const n of [good,fake]) {
    n.fills=[{...solid,boundVariables:{color:{type:'VARIABLE_ALIAS',id:'var:1'}}}];
    n.resolvedVariableModes={col:'light'};n.boundVariables={itemSpacing:{id:'space'}};
  }
  wrong.fills=[solid];wrong.resolvedVariableModes={col:'dark'};
  const where={name:'Button'},rules=[
    {kind:'component',key:'brand',where},{kind:'mode',collectionId:'col',modeId:'light',where},
    {kind:'binding',field:'itemSpacing',variableId:'space',where},{kind:'solidFillToken',variableId:'var:1',where}
  ];
  const [r]=await f.run({op:'audit',rules});assert.equal(r.passed,false);
  assert.deepEqual(r.checks.map(c=>[c.matched,c.failed]),[[3,2],[3,1],[3,1],[3,1]]);
  const [paged]=await f.run({op:'audit',rules,offset:3,limit:2});assert.deepEqual(paged.findings,r.findings.slice(3));
  assert.ok((await f.run({op:'audit',root:good.id,rules}))[0].passed);
  const [empty]=await f.run({op:'audit',rules:[{kind:'binding',field:'width',where:{name:'Missing'}}]});
  assert.equal(empty.passed,false);assert.equal(empty.checks[0].matched,0);
  const [handoff,variables,collections]=await f.run({op:'handoff',root:good.id},{op:'catalog',search:'brand'},{op:'catalog',kind:'collection'});
  assert.equal(handoff.layers[0].component.key,'brand');assert.deepEqual(handoff.layers[0].tokens.itemSpacing,['space']);
  assert.equal(variables.items[0].id,'var:1');assert.equal(collections.items[0].modes[0].modeId,'light');
});

test('selection requests release the lane and capture only explicit confirmation',async()=>{
  const f=canvasFixture();await f.open();
  const [ticket]=await f.run({op:'requestSelection',prompt:'Which card?'});
  const [context]=await f.run({op:'context'});assert.equal(context.selection.length,1);
  f.page.selection=[];await f.send({type:'answerSelection',id:ticket.id,accept:true});
  assert.equal((await f.run({op:'selectionStatus',id:ticket.id}))[0].state,'waiting');
  f.page.selection=[f.root];await f.send({type:'answerSelection',id:ticket.id,accept:true});
  f.page.selection=[];const [confirmed]=await f.run({op:'selectionStatus',id:ticket.id});assert.equal(confirmed.layers[0].id,f.root.id);
  const [second]=await f.run({op:'requestSelection',prompt:'Another?'});
  f.advance(120001);assert.equal((await f.run({op:'selectionStatus',id:second.id}))[0].state,'expired');
});

test('page feed is opt-in, reports dropped events and refuses cursors from another interval',async()=>{
  const f=canvasFixture();await f.open();
  assert.deepEqual((await f.run({op:'changes'}))[0],{active:false});
  await f.send({type:'watchPage',enabled:true});
  const {stream}= (await f.run({op:'changes'}))[0];
  f.listeners.get('nodechange')({nodeChanges:Array.from({length:300},()=>({type:'PROPERTY_CHANGE',node:f.root,properties:['name']}))});
  const [page]=await f.run({op:'changes',stream,after:0,limit:3});assert.equal(page.gap,true);assert.equal(page.next,47);
  assert.equal(page.events[0].id,f.root.id);
  f.listeners.get('currentpagechange')();assert.equal((await f.run({op:'changes'}))[0].active,false);
  await f.send({type:'watchPage',enabled:true});
  assert.match((await f.raw({op:'changes',stream,after:page.next})).error,/restarted/);
});

test('a FigJam diagram creates native text and attaches its connectors by ID',async()=>{
  const f=canvasFixture();await f.open('board-key','figjam');
  const [, ,line]=await f.run({op:'create',type:'STICKY',text:'Start',as:'start'},
    {op:'create',type:'STICKY',text:'Finish',as:'end'},{op:'create',type:'CONNECTOR',from:'@start',to:'@end'});
  const notes=f.page.children.filter(n=>n.type==='STICKY'), connector=f.page.children.find(n=>n.id===line.id);
  assert.equal(notes[0].text.characters,'Start');assert.equal(connector.connectorStart.endpointNodeId,notes[0].id);
  assert.equal(connector.connectorEnd.endpointNodeId,notes[1].id);
});

test('1,000 solid fills produce the same violation count with bounded audit output',async t=>{
  const f=canvasFixture();await f.open();
  for (let i=0;i<1000;i++) f.make('RECTANGLE','Brand swatch '+i,f.root).fills=[solid];
  const q={op:'query',root:f.root.id,where:{type:'RECTANGLE'},fields:['fills'],limit:500};
  const pages=[await f.raw(q),await f.raw({...q,offset:500})];
  const nodes=pages.flatMap(p=>p.results[0].nodes);
  const baseline=nodes.filter(n=>n.fills.some(p=>p.type==='SOLID' && !p.boundVariables?.color)).length;
  const report=await f.raw({op:'audit',root:f.root.id,rules:[{kind:'solidFillToken',where:{type:'RECTANGLE'}}],limit:0});
  assert.equal(report.results[0].total,baseline);assert.equal(baseline,1000);
  const inputBytes=pages.reduce((n,p)=>n+Buffer.byteLength(JSON.stringify(p)),0),outputBytes=Buffer.byteLength(JSON.stringify(report));
  assert.ok(inputBytes/outputBytes>100);
  t.diagnostic('Same 1,000 violations. Paged layer-and-fill results '+inputBytes+' bytes. Count-only audit '+outputBytes+' bytes. Ratio '+(inputBytes/outputBytes).toFixed(1)+'x.');
});
