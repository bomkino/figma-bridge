import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {version, atLeast} from '../bridge/shared.mjs';
import {loadGuide, extractImages, promptList, getPrompt, instructions} from '../bridge/kit.mjs';

const base=fileURLToPath(new URL('../',import.meta.url));
const source=fs.readFileSync(path.join(base,'plugin/code.js'),'utf8');
const sleep=ms=>new Promise(done=>setTimeout(done,ms));

// A canvas with per-character text styling, variables, styles, toasts and absolute bounds.
function canvas({editorType='figma',fileKey='key-five'}={}) {
  const mixed=Symbol('mixed'), nodes=new Map(), saved=new Map(), listeners=new Map(), toasts=[], loaded=[];
  let next=0, time=Date.now(), api, messages=[];
  const doc={type:'DOCUMENT',id:'0:0',name:'Studio file',children:[]};
  const containers=new Set(['PAGE','FRAME','INSTANCE','COMPONENT','SLIDE','GROUP']);
  function make(type,name,parent,extra={}) {
    const n={id:'5:'+ ++next,type,name,parent:null,x:0,y:0,width:100,height:100,opacity:1,visible:true,rotation:0,
      fills:[],strokes:[],effects:[],
      async exportAsync(opts) {return Uint8Array.from([137,80,78,71,Math.round(opts.constraint.value*100)]);}};
    if (containers.has(type)) n.children=[];
    Object.defineProperty(n,'absoluteBoundingBox',{configurable:true,get() {
      let x=this.x,y=this.y;for (let p=this.parent;p && p.type!=='PAGE' && p.type!=='DOCUMENT';p=p.parent) {x+=p.x;y+=p.y;}
      return {x,y,width:this.width,height:this.height};
    }});
    Object.assign(n,extra);
    if (parent) {n.parent=parent;parent.children.push(n);}
    n.remove=()=>{n.removed=true;n.parent.children.splice(n.parent.children.indexOf(n),1);nodes.delete(n.id);};
    nodes.set(n.id,n);
    return n;
  }
  // runs: [[text, style]] where style is a shared object {font, size, textStyleId}
  function text(parent,runs,extra={}) {
    const n=make('TEXT','Text',parent,extra);
    n.chars=[];n.styles=[];
    for (const [t,st] of runs) for (const ch of t) {n.chars.push(ch);n.styles.push(st);}
    const uniform=key=>{const v=n.styles.map(st=>JSON.stringify(st[key] ?? ''));return new Set(v).size<=1;};
    Object.defineProperties(n,{
      characters:{get:()=>n.chars.join('')},
      fontName:{get:()=>uniform('font')?n.styles[0].font:mixed},
      fontSize:{get:()=>uniform('size')?n.styles[0].size:mixed,set(v) {
        assert.ok(n.styles.every(st=>loaded.some(f=>f.family===st.font.family && f.style===st.font.style)),'font not loaded');
        n.styles=n.styles.map(st=>({...st,size:v}));
      }},
      textStyleId:{get:()=>uniform('textStyleId')?(n.styles[0].textStyleId || ''):mixed}
    });
    n.insertCharacters=(at,t,use='BEFORE')=>{
      const st=use==='BEFORE'?(n.styles[at-1] ?? n.styles[at]):(n.styles[at] ?? n.styles[at-1]);
      n.chars.splice(at,0,...t);n.styles.splice(at,0,...[...t].map(()=>st));
    };
    n.deleteCharacters=(a,b)=>{n.chars.splice(a,b-a);n.styles.splice(a,b-a);};
    n.getStyledTextSegments=(fields,a=0,b=n.chars.length)=>{
      const out=[];
      for (let i=a;i<b;i++) {
        const last=out[out.length-1];
        if (last && n.styles[i]===n.styles[i-1] && i>a) {last.end=i+1;last.characters+=n.chars[i];}
        else out.push({start:i,end:i+1,characters:n.chars[i],fontSize:n.styles[i].size});
      }
      return out;
    };
    n.getRangeAllFontNames=(a,b)=>{const seen=new Map();for (const st of n.styles.slice(a,b)) seen.set(JSON.stringify(st.font),st.font);return [...seen.values()];};
    return n;
  }
  const page=make('PAGE','Page 1',doc);
  Object.assign(page,{selection:[],backgrounds:[{type:'SOLID',color:{r:0.96,g:0.96,b:0.96}}],loadAsync:async()=>{},
    on:(k,cb)=>listeners.set(k,cb),off:k=>listeners.delete(k)});
  const variables=[
    {id:'VariableID:1:1',key:'lime',name:'brand/lime',resolvedType:'COLOR',variableCollectionId:'col',valuesByMode:{light:{r:0.831,g:0.98,b:0.459,a:1}},codeSyntax:{WEB:'var(--brand-lime)'}},
    {id:'VariableID:1:2',key:'space',name:'space/4',resolvedType:'FLOAT',variableCollectionId:'col',valuesByMode:{light:16}}
  ];
  const styles=[{id:'S:heading,',key:'h',name:'Heading/H1',type:'TEXT',fontName:{family:'Inter',style:'Bold'},fontSize:48},
    {id:'S:ink,',key:'i',name:'Ink',type:'PAINT',paints:[{type:'SOLID',color:{r:0,g:0,b:0}}]}];
  async function open(key=fileKey) {
    messages=[];
    let ready;const shown=new Promise(done=>ready=done);
    api={fileKey:key,editorType,root:doc,currentPage:page,mixed,showUI:ready,commitUndo(){},
      ui:{postMessage:m=>messages.push(m),resize(){}},on:(k,cb)=>listeners.set(k,cb),
      viewport:{scrollAndZoomIntoView(){}},getNodeByIdAsync:async id=>nodes.get(id) || null,
      clientStorage:{keysAsync:async()=>[...saved.keys()],setAsync:async(k,v)=>saved.set(k,structuredClone(v)),
        getAsync:async k=>structuredClone(saved.get(k)),deleteAsync:async k=>saved.delete(k)},
      base64Encode:bytes=>Buffer.from(bytes).toString('base64'),loadFontAsync:async f=>{loaded.push(f);},
      notify:(message,options)=>{const t={message,options,cancelled:false,cancel(){t.cancelled=true;}};toasts.push(t);return t;},
      variables:{getVariableByIdAsync:async id=>variables.find(v=>v.id===id) || null,getLocalVariablesAsync:async()=>variables,
        getLocalVariableCollectionsAsync:async()=>[{id:'col',key:'ck',name:'Brand',modes:[{modeId:'light',name:'Light'}],defaultModeId:'light'}],
        setBoundVariableForPaint:(paint,field,v)=>({...paint,boundVariables:{[field]:{type:'VARIABLE_ALIAS',id:v.id}}})},
      getStyleByIdAsync:async id=>styles.find(st=>st.id===id) || null,
      getLocalTextStylesAsync:async()=>styles.filter(st=>st.type==='TEXT'),getLocalPaintStylesAsync:async()=>styles.filter(st=>st.type==='PAINT')};
    vm.runInNewContext(source,{figma:api,__html__:'/* BRIDGE_BOOT */ null',console,Date:class extends Date {static now() {return time;}}});
    await shown;
  }
  async function raw(commands,extra={}) {
    const request=String(Math.random());
    await api.ui.onmessage({type:'run',commands,request,...extra});
    return JSON.parse(JSON.stringify(messages.find(m=>m.type==='result' && m.request===request).result));
  }
  async function run(...commands) {const r=await raw(commands);assert.ok(r.ok,r.error);return r.results;}
  return {open,raw,run,make,text,page,nodes,toasts,loaded,listeners,saved,mixed:()=>mixed,messages:()=>messages,
    send:msg=>api.ui.onmessage(msg),advance:ms=>{time+=ms;}};
}
const solid=(r,g,b,extra={})=>({type:'SOLID',color:{r,g,b},opacity:1,visible:true,blendMode:'NORMAL',boundVariables:{},...extra});
const inter=(style='Regular')=>({family:'Inter',style});

test('versions agree across plugin, helper and gates compare by order', ()=>{
  assert.match(source,new RegExp("const version='"+version.replace(/\./g,'\\.')+"'"));
  assert.ok(atLeast('5.0.0','4.0.0'));assert.ok(atLeast('4.0.0','4.0.0'));assert.ok(atLeast('10.0.0','9.9.9'));
  assert.ok(!atLeast('3.9.9','4.0.0'));assert.ok(!atLeast(null,'4.0.0'));
});

test('copy edits keep bold and italic runs, revert exactly, and survive a reopened panel', async()=>{
  const f=canvas();await f.open();
  const frame=f.make('FRAME','Slide',f.page);
  const regular={font:inter()}, bold={font:inter('Bold')};
  const line=f.text(frame,[['Our ',regular],['Draft',bold],[' plan and the Draft deck',regular]]);
  const [plan]=await f.run({op:'plan',root:frame.id,where:{type:'TEXT'},change:{replaceText:{from:'Draft',to:'Final cut'}}});
  assert.equal(plan.changed,1);
  await f.run({op:'apply',id:plan.id});
  assert.equal(line.characters,'Our Final cut plan and the Final cut deck');
  const runs=line.getStyledTextSegments([]).map(s=>[s.characters,line.styles[s.start]===bold?'b':'r']);
  assert.deepEqual(runs,[['Our ','r'],['Final cut','b'],[' plan and the Final cut deck','r']]);
  await f.open();
  await f.run({op:'revert',id:plan.id});
  assert.equal(line.characters,'Our Draft plan and the Draft deck');
  assert.deepEqual(line.getStyledTextSegments([]).map(s=>s.characters),['Our ','Draft',' plan and the Draft deck']);
  // A run split across two styles cannot be replaced exactly, so the preview refuses it.
  const split=f.text(frame,[['Dr',bold],['aft notes',regular]]);
  const refused=await f.raw([{op:'plan',root:frame.id,where:{type:'TEXT'},change:{replaceText:{from:'Draft',to:'Final'}}}]);
  assert.equal(refused.ok,false);assert.match(refused.error,/Mixed styling inside "Draft"/);assert.equal(split.characters,'Draft notes');
});

test('tokens bind raw fills by exact color with a toast revert, sizes guard text styles, strokes and radii revert', async()=>{
  const f=canvas();await f.open();
  const frame=f.make('FRAME','Card',f.page);
  const lime=[0.831,0.98,0.459];
  const a=f.make('RECTANGLE','A',frame,{fills:[solid(...lime,{opacity:0.5})]}), b=f.make('RECTANGLE','B',frame,{fills:[solid(...lime)]});
  const other=f.make('RECTANGLE','Other',frame,{fills:[solid(1,0,0)]});
  const [count]=await f.run({op:'query',root:frame.id,where:{fillColor:'#d4fa75',type:'RECTANGLE|ELLIPSE'},limit:0});
  assert.equal(count.total,2);
  const plan=(await f.raw([{op:'plan',root:frame.id,where:{fillColor:'#D4FA75'},change:{fillToken:'VariableID:1:1'}}],{actor:'Claude'})).results[0];
  assert.deepEqual(plan.sample[0].after,{color:'#D4FA75',variable:'VariableID:1:1',name:'brand/lime'});
  const applied=await f.raw([{op:'apply',id:plan.id,expectCount:2}],{actor:'Claude'});
  assert.ok(applied.ok,applied.error);
  assert.equal(a.fills[0].boundVariables.color.id,'VariableID:1:1');assert.equal(a.fills[0].opacity,0.5);
  assert.deepEqual(other.fills[0].boundVariables,{});
  const toast=f.toasts.at(-1);assert.equal(toast.message,'Claude changed color token on 2 layers');assert.equal(toast.options.button.text,'Revert');
  toast.options.button.action();
  for (let i=0;i<20 && b.fills[0].boundVariables.color;i++) await sleep(5);
  assert.deepEqual(b.fills[0].boundVariables,{});assert.equal(a.fills[0].opacity,0.5);
  assert.match(f.toasts.at(-1).message,/Reverted 2 layers/);
  // A designer's own panel action makes no toast.
  assert.equal((await f.raw([{op:'plan',root:frame.id,where:{name:'Other'},change:{fillToken:'VariableID:1:2'}}])).ok,false);
  other.strokes=[solid(0.2,0.2,0.2)];
  const [stroke]=await f.run({op:'plan',root:frame.id,where:{name:'Other'},change:{strokeColor:'#000000'}});
  const toastsBefore=f.toasts.length;
  await f.run({op:'apply',id:stroke.id});assert.equal(other.strokes[0].color.r,0);assert.equal(f.toasts.length,toastsBefore);
  await f.run({op:'revert',id:stroke.id});assert.equal(other.strokes[0].color.r,0.2);
  a.cornerRadius=4;b.cornerRadius=4;other.cornerRadius=f.mixed();
  assert.match((await f.raw([{op:'plan',root:frame.id,where:{type:'RECTANGLE'},change:{cornerRadius:12}}])).error,/Mixed corner radii/);
  const [radius]=await f.run({op:'plan',root:frame.id,where:{fillColor:'#D4FA75'},change:{cornerRadius:12}});
  await f.run({op:'apply',id:radius.id});assert.equal(a.cornerRadius,12);await f.run({op:'revert',id:radius.id});assert.equal(b.cornerRadius,4);
  const styled={font:inter(),size:14,textStyleId:'S:heading,'}, loose={font:inter(),size:11};
  const caption=f.text(frame,[['Caption',loose]]);f.text(frame,[['Heading',styled]],{name:'Styled'});
  assert.match((await f.raw([{op:'plan',root:frame.id,where:{type:'TEXT'},change:{fontSize:14}}])).error,/Text style on/);
  const [size]=await f.run({op:'plan',root:frame.id,where:{type:'TEXT',name:'Text'},change:{fontSize:14}});
  await f.run({op:'apply',id:size.id});assert.equal(caption.fontSize,14);
  await f.run({op:'revert',id:size.id});assert.equal(caption.fontSize,11);
});

test('agents see the selection, look at it within a size budget, and address it as $selection', async()=>{
  const f=canvas();await f.open();
  const card=f.make('FRAME','Hero card',f.page,{width:2048,height:1024});
  const side=f.make('FRAME','Side',f.page,{width:100,height:400});
  assert.match((await f.raw([{op:'view'}])).error,/Nothing is selected/);
  f.page.selection=[card];f.listeners.get('selectionchange')();
  const meta=JSON.parse(JSON.stringify(f.messages().filter(m=>m.type==='meta').at(-1).meta));
  assert.deepEqual(meta.selection,{count:1,layers:[{id:card.id,type:'FRAME',name:'Hero card'}]});
  const [look]=await f.run({op:'view'});
  assert.equal(look.views.length,1);assert.equal(look.views[0].scale,0.5);assert.equal(look.views[0].format,'PNG');
  assert.equal(Buffer.from(look.views[0].base64,'base64')[4],50);
  const [two]=await f.run({op:'view',ids:[card.id,side.id],maxSize:200});
  assert.deepEqual(two.views.map(v=>v.scale),[0.098,0.5]);
  const [renamed]=await f.run({op:'update',id:'$selection',props:{name:'Hero'}});
  assert.equal(renamed.name,'Hero');
  f.page.selection=[card,side];
  assert.match((await f.raw([{op:'read',id:'$selection'}])).error,/exactly one selected layer. 2 are selected/);
  const [exported]=await f.run({op:'export',id:side.id,maxSize:100});assert.equal(Buffer.from(exported.base64,'base64')[4],25);
});

test('handoff carries colors, type, spacing, effects, component props and token and style names', async()=>{
  const f=canvas();await f.open();
  const card=f.make('FRAME','Card',f.page,{layoutMode:'VERTICAL',paddingTop:24,paddingRight:24,paddingBottom:24,paddingLeft:24,itemSpacing:12,
    primaryAxisAlignItems:'MIN',counterAxisAlignItems:'CENTER',layoutSizingHorizontal:'FIXED',layoutSizingVertical:'HUG',cornerRadius:16,
    fills:[solid(0.831,0.98,0.459,{boundVariables:{color:{type:'VARIABLE_ALIAS',id:'VariableID:1:1'}}})],
    boundVariables:{fills:[{type:'VARIABLE_ALIAS',id:'VariableID:1:1'}],itemSpacing:{type:'VARIABLE_ALIAS',id:'VariableID:1:2'}},
    effects:[{type:'DROP_SHADOW',visible:true,offset:{x:0,y:4},radius:12,spread:0,color:{r:0,g:0,b:0,a:0.25}}],fillStyleId:'',effectStyleId:''});
  const title=f.text(card,[['Launch week',{font:inter('Bold'),size:32,textStyleId:'S:heading,'}]],{lineHeight:{unit:'PERCENT',value:120},
    letterSpacing:{unit:'PERCENT',value:-2},textAlignHorizontal:'CENTER',fontWeight:700,layoutSizingHorizontal:'FILL',layoutSizingVertical:'HUG',
    fills:[solid(0,0,0)],fillStyleId:'S:ink,'});
  const button=f.make('INSTANCE','Button',card,{componentProperties:{'Size':{type:'VARIANT',value:'Large'},'Label#2:0':{type:'TEXT',value:'Buy'}},
    getMainComponentAsync:async()=>({id:'c:1',key:'button',name:'Button'})});
  f.page.selection=[card];
  const [h]=await f.run({op:'handoff',limit:10});
  const [root,heading,cta]=h.layers;
  assert.deepEqual(root.fill,['#D4FA75']);assert.equal(root.radius,16);assert.deepEqual(root.padding,[24,24,24,24]);
  assert.equal(root.gap,12);assert.deepEqual(root.align,['MIN','CENTER']);assert.deepEqual(root.sizing,['FIXED','HUG']);
  assert.deepEqual(root.effects,['0 4 12 0 #000000/25']);
  assert.deepEqual(heading.font,{family:'Inter',style:'Bold',size:32,weight:700,lineHeight:'120%',letterSpacing:'-2%',align:'CENTER'});
  assert.deepEqual(heading.styles,{text:'S:heading,',fill:'S:ink,'});assert.deepEqual(heading.sizing,['FILL','HUG']);
  assert.deepEqual(cta.props,{'Size':'Large','Label#2:0':'Buy'});assert.equal(cta.component.key,'button');
  assert.deepEqual(h.variables['VariableID:1:1'],{name:'brand/lime',type:'COLOR',web:'var(--brand-lime)'});
  assert.equal(h.variables['VariableID:1:2'].name,'space/4');
  assert.deepEqual(h.styles['S:heading,'],{name:'Heading/H1',type:'TEXT'});
  const [plain]=await f.run({op:'handoff',limit:10,style:false});
  assert.equal(plain.layers[0].fill,undefined);assert.equal(plain.variables,undefined);assert.deepEqual(plain.layers[0].tokens.itemSpacing,['VariableID:1:2']);
  assert.ok(title && button);
});

test('catalogs list fonts in use, local styles and variable values with code syntax', async()=>{
  const f=canvas();await f.open();
  const frame=f.make('FRAME','Deck',f.page);
  for (let i=0;i<3;i++) f.text(frame,[['Body '+i,{font:inter(),size:16}]]);
  f.text(frame,[['Title ',{font:{family:'Söhne',style:'Halbfett'},size:40}],['mix',{font:inter(),size:40}]]);
  const [fonts,styles,vars]=await f.run({op:'catalog',kind:'font',root:frame.id},{op:'catalog',kind:'style'},{op:'catalog',kind:'variable',search:'lime'});
  assert.deepEqual(fonts.items.map(i=>[i.name,i.layers]),[['Inter Regular',4],['Söhne Halbfett',1]]);
  assert.deepEqual(styles.items.map(i=>[i.name,i.type]),[['Heading/H1','TEXT'],['Ink','PAINT']]);
  assert.equal(styles.items[0].font,'Inter Bold 48');assert.deepEqual(styles.items[1].paints,['#000000']);
  assert.deepEqual(vars.items[0],{id:'VariableID:1:1',key:'lime',name:'brand/lime',type:'COLOR',collectionId:'col',collection:'Brand',value:'#D4FA75',web:'var(--brand-lime)'});
});

test('deck audit counts off-brand fonts, detached text, small type, placeholder copy and contrast, and admits what it cannot verify', async()=>{
  const f=canvas();await f.open();
  const slide=f.make('FRAME','Slide 1',f.page,{x:0,y:0,width:1920,height:1080,fills:[solid(1,1,1)]});
  const panel=f.make('RECTANGLE','Dark panel',slide,{x:100,y:100,width:800,height:400,fills:[solid(0.1,0.1,0.1)]});
  const photo=f.make('RECTANGLE','Photo',slide,{x:1000,y:100,width:800,height:400,fills:[{type:'IMAGE',visible:true,opacity:1}]});
  const ok={font:inter(),size:24,textStyleId:'S:heading,'}, tiny={font:inter(),size:9}, comic={font:{family:'Comic Sans MS',style:'Regular'},size:30};
  const onPanel=f.text(slide,[['White on dark',ok]],{x:120,y:120,width:300,height:40,fills:[solid(1,1,1)]});
  const grey=f.text(slide,[['Grey on white',tiny]],{x:120,y:700,width:300,height:20,fills:[solid(0.8,0.8,0.8)]});
  const onPhoto=f.text(slide,[['On the photo',comic]],{x:1100,y:200,width:300,height:40,fills:[solid(1,1,1)]});
  const lorem=f.text(slide,[['Lorem ipsum dolor',ok]],{x:120,y:800,width:300,height:40,fills:[solid(0,0,0)]});
  const rules=[{kind:'fontFamily',families:['Inter']},{kind:'textStyle'},{kind:'minFontSize',size:12},{kind:'contrast'},
    {kind:'absent',where:{textContains:'lorem'}},{kind:'absent',where:{textContains:'TK'}}];
  const [report]=await f.run({op:'audit',root:slide.id,rules,limit:20});
  assert.deepEqual(report.checks.map(c=>[c.kind,c.matched,c.failed]),
    [['fontFamily',4,1],['textStyle',4,2],['minFontSize',4,1],['contrast',4,1],['absent',1,1],['absent',0,0]]);
  assert.equal(report.passed,false);
  const contrast=report.findings.find(x=>x.rule===3);
  assert.equal(contrast.node.id,grey.id);assert.equal(contrast.actual.background,'#FFFFFF');assert.ok(contrast.actual.ratio<1.7);assert.equal(contrast.actual.needed,4.5);
  assert.equal(report.checks[3].unverified,1);assert.deepEqual(report.checks[3].reasons,{image:1});
  assert.deepEqual(report.findings.find(x=>x.rule===0).actual,['Comic Sans MS']);
  // Placeholder rules pass when nothing matches, unlike rules that must find a target.
  const [clean]=await f.run({op:'audit',root:panel.id===onPanel.id?slide.id:slide.id,rules:[{kind:'absent',where:{textContains:'TK'}}]});
  assert.equal(clean.passed,true);
  // Translucent text blends over its backdrop before the ratio is computed.
  onPanel.fills=[solid(1,1,1,{opacity:0.2})];
  const [faded]=await f.run({op:'audit',root:slide.id,rules:[{kind:'contrast',where:{textContains:'white on dark'}}]});
  assert.equal(faded.findings[0].actual.text,'#474747');
  assert.ok(photo && onPhoto && lorem);
});

test('instance properties set after loading the fonts inside, and selection requests ping the designer', async()=>{
  const f=canvas();await f.open();
  const button=f.make('INSTANCE','Button',f.page,{componentProperties:{'Label#2:0':{type:'TEXT',value:'Buy'}}});
  f.text(button,[['Buy',{font:inter('Medium'),size:16}]]);
  button.setProperties=props=>{
    assert.ok(f.loaded.some(x=>x.style==='Medium'),'text font must load first');
    for (const [k,v] of Object.entries(props)) button.componentProperties[k].value=v;
  };
  const [set]=await f.run({op:'setProperties',id:button.id,properties:{'Label#2:0':'Book a call'}});
  assert.deepEqual(set.properties,{'Label#2:0':'Book a call'});
  assert.match((await f.raw([{op:'setProperties',id:f.page.id,properties:{a:1}}])).error,/component instance|Node/);
  const ticket=(await f.raw([{op:'requestSelection',prompt:'Which card?'}],{actor:'Codex'})).results[0];
  const ask=f.toasts.at(-1);assert.equal(ask.message,'Codex asks: Which card?');assert.equal(ask.options.button.text,'Use selection');
  ask.options.button.action();
  assert.match(f.toasts.at(-1).message,/^Select 1–100 layers first\. Codex asks/);
  f.page.selection=[button];f.toasts.at(-1).options.button.action();
  assert.equal((await f.run({op:'selectionStatus',id:ticket.id}))[0].state,'confirmed');
});

test('agent kit: topic guide, slash-command prompts, images out of JSON and compact instructions', ()=>{
  const guide=loadGuide(new URL('../COMMANDS.md',import.meta.url));
  const index=guide.read();
  assert.ok(index.length<guide.text.length/4,'the topic index is a fraction of the guide');
  for (const slug of ['bulk-edits','audit','handoff-and-snapshots','targets']) assert.ok(guide.topics.some(t=>t.slug===slug),slug);
  assert.match(guide.read('bulk'),/^## Bulk edits/);assert.throws(()=>guide.read('nonsense'),/Unknown guide topic/);
  assert.equal(guide.read('all'),guide.text);
  const value={ok:true,results:[{views:[{id:'1',format:'PNG',base64:'iVBOR'},{id:'2',error:'cannot render'}]},{visual:{before:{png:'AAAA'},after:{error:'x'}}}]};
  const images=extractImages(value);
  assert.deepEqual(images.map(i=>[i.mimeType,i.data]),[['image/png','iVBOR'],['image/png','AAAA']]);
  assert.equal(value.results[0].views[0].image,1);assert.equal(value.results[0].views[0].base64,undefined);assert.equal(value.results[1].visual.before.image,2);
  assert.deepEqual(promptList().map(p=>p.name),['audit','deck-qa','handoff','fix-colors','critique']);
  const qa=getPrompt('deck-qa',{fonts:'Inter, Söhne',minSize:'20'}).messages[0].content.text;
  assert.match(qa,/\["Inter","Söhne"\]/);assert.match(qa,/minFontSize size 20/);
  assert.match(getPrompt('audit',{scope:'page'}).messages[0].content.text,/"\$page"/);
  assert.ok(instructions.length<1600);
});

test('the panel sets type in the pinned pitch.dog type system, with the governed font files', ()=>{
  const html=fs.readFileSync(path.join(base,'plugin/ui.html'),'utf8');
  const css=fs.readFileSync(path.join(base,'bridge/fonts/pitchdog-ui.css'),'utf8');
  const pin=JSON.parse(fs.readFileSync(path.join(base,'bridge/fonts/type-system.json'),'utf8'));
  assert.equal(pin.tag,'v13.1.1');assert.match(pin.commit,/^[0-9a-f]{40}$/);
  // The role layer is the canonical file, unchanged, and the panel names the commit it came from.
  assert.ok(html.includes('<style id="pd-ui">\n'+css+'</style>'));assert.ok(html.includes(pin.commit));
  for (const f of pin.files) assert.equal(createHash('sha256').update(fs.readFileSync(path.join(base,'bridge/fonts',f.file))).digest('hex'),f.sha256);
  const roles=new Set([...css.matchAll(/data-pd-ui="([a-z-]+)"/g)].map(m=>m[1]));
  const used=[...html.matchAll(/data-pd-ui(?:="|',')([a-z-]+)/g)].map(m=>m[1]);
  assert.ok(used.length>30);
  for (const role of used) assert.ok(roles.has(role),'Unknown type role '+role);
  // An unlayered font reset on controls would silently beat every role in the layer.
  assert.doesNotMatch(html,/\nbutton,input,textarea,select \{font:inherit/);
});

test('targets: one open file needs no ID, short IDs and loose names resolve, and a reopened panel keeps the old ID working', {timeout:30000}, async t=>{
  const probe=net.createServer();await new Promise(done=>probe.listen(0,'127.0.0.1',done));
  const port=probe.address().port;await new Promise(done=>probe.close(done));
  const state=fs.mkdtempSync(path.join(os.tmpdir(),'pd5-'));
  const short=fs.realpathSync(state).length>80?fs.mkdtempSync('/tmp/pd5-'):state;
  const env={...process.env,PITCHDOG_STATE:short,PITCHDOG_PORT:String(port)};
  const service=spawn(process.execPath,[path.join(base,'bridge/server.mjs')],{env,stdio:['ignore','ignore','ignore']});
  t.after(()=>{service.kill();fs.rmSync(short,{recursive:true,force:true});if (short!==state) fs.rmSync(state,{recursive:true,force:true});});
  const socket=path.join(short,'agent.sock');
  for (let i=0;i<150 && !fs.existsSync(socket);i++) await sleep(20);
  const control=(route,data={})=>new Promise((resolve,reject)=>{
    const req=http.request({socketPath:socket,path:route,method:'POST',headers:{'content-type':'application/json'}},res=>{
      let s='';res.on('data',c=>s+=c);res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(s)}));
    });req.on('error',reject);req.end(JSON.stringify(data));
  });
  const {code}=(await control('/pair')).data;
  const plugin=(route,data,key)=>fetch('http://localhost:'+port+route,{method:'POST',headers:{'content-type':'application/json',Origin:'null',...(key?{Authorization:'Bearer '+key}:{})},body:JSON.stringify(data)}).then(async r=>({status:r.status,data:await r.json()}));
  const key=(await plugin('/pair',{code})).data.key;
  // The panel's fonts come from the helper, byte for byte, readable from the plugin frame's null origin.
  const pin=JSON.parse(fs.readFileSync(path.join(base,'bridge/fonts/type-system.json'),'utf8'));
  for (const f of pin.files) {
    const font=await fetch('http://localhost:'+port+'/fonts/'+f.file,{headers:{Origin:'null'}});
    assert.equal(font.status,200);assert.equal(font.headers.get('content-type'),'font/woff2');assert.equal(font.headers.get('access-control-allow-origin'),'null');
    assert.equal(createHash('sha256').update(Buffer.from(await font.arrayBuffer())).digest('hex'),f.sha256);
  }
  assert.equal((await fetch('http://localhost:'+port+'/fonts/pd-head.woff2')).status,405);
  assert.match((await control('/resolve',{})).data.error,/No Figma file is connected/);
  const deck=(await plugin('/connect',{name:'Negus pitch deck',editor:'slides',fileKey:'DeckKey',protocol:4,selection:{count:2,layers:[{id:'1:2',type:'FRAME',name:'Cover'},{id:'1:3',type:'TEXT',name:'Title'}]}},key)).data;
  assert.equal((await control('/resolve',{})).data.id,deck.id);
  const listed=(await control('/files')).data.files[0];
  assert.equal(listed.short,deck.id.slice(0,8));assert.deepEqual(listed.selection.layers.map(n=>n.name),['Cover','Title']);
  await plugin('/state',{...deck,selection:{count:1,layers:[{id:'9:9',type:'RECTANGLE',name:'Badge'}]}},key);
  assert.equal((await control('/files')).data.files[0].selection.layers[0].name,'Badge');
  const brand=(await plugin('/connect',{name:'Brand book',editor:'figma',fileKey:'BrandKey',protocol:4},key)).data;
  assert.match((await control('/resolve',{})).data.error,/Several files are open. Choose one: .*Negus pitch deck \(/);
  assert.equal((await control('/resolve',{file:'#'+brand.id.slice(0,8)})).data.id,brand.id);
  assert.equal((await control('/resolve',{file:'name:negus'})).data.id,deck.id);
  assert.equal((await control('/resolve',{file:'name:n'})).status,409);
  // The designer closes and reopens the plugin. The agent still holds the old connection ID.
  await plugin('/disconnect',deck,key);
  const reopened=(await plugin('/connect',{name:'Negus pitch deck',editor:'slides',fileKey:'DeckKey',protocol:4},key)).data;
  assert.equal((await control('/resolve',{file:deck.id})).data.id,reopened.id);
  // A panel that vanished without a goodbye is replaced once it has missed its poll window.
  assert.equal((await plugin('/connect',{name:'Brand book',editor:'figma',fileKey:'BrandKey',protocol:4},key)).status,409);
  await sleep(5200);
  const again=await plugin('/connect',{name:'Brand book',editor:'figma',fileKey:'BrandKey',protocol:4},key);
  assert.equal(again.status,200);assert.equal((await control('/resolve',{file:brand.id})).data.id,again.data.id);
});
