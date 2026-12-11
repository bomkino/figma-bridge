// v6: motion media. Probe without ffmpeg, place and swap in one command, and stream bytes helper → panel.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {probeMedia, probeFile, listMedia} from '../bridge/media.mjs';

const base=fileURLToPath(new URL('../',import.meta.url));
const source=fs.readFileSync(path.join(base,'plugin/code.js'),'utf8');
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
const plain=v=>JSON.parse(JSON.stringify(v));

const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
const box=(type,...parts)=>{const body=Buffer.concat(parts);return Buffer.concat([u32(body.length+8),Buffer.from(type,'latin1'),body]);};
function mp4({width=1920,height=1080,seconds=4,rotate=false,moovLast=false,brand='isom'}={}) {
  const mvhd=Buffer.alloc(100);mvhd.writeUInt32BE(600,12);mvhd.writeUInt32BE(seconds*600,16);
  const tkhd=Buffer.alloc(84), matrix=40;
  const m=rotate?[0,1,-1,0]:[1,0,0,1];
  tkhd.writeInt32BE(m[0]*65536,matrix);tkhd.writeInt32BE(m[1]*65536,matrix+4);tkhd.writeInt32BE(m[2]*65536,matrix+12);tkhd.writeInt32BE(m[3]*65536,matrix+16);
  tkhd.writeUInt32BE(width*65536,76);tkhd.writeUInt32BE(height*65536,80);
  const audio=box('trak',box('tkhd',Buffer.alloc(84)));
  const moov=box('moov',box('mvhd',mvhd),audio,box('trak',box('tkhd',tkhd)));
  const ftyp=box('ftyp',Buffer.from(brand,'latin1'),Buffer.alloc(4)), mdat=box('mdat',Buffer.alloc(4096,7));
  return moovLast?Buffer.concat([ftyp,mdat,moov]):Buffer.concat([ftyp,moov,mdat]);
}
const ebml=(id,body)=>Buffer.concat([Buffer.from(id),Buffer.from([0x80|body.length]),body]);
function webm() {
  const scale=Buffer.from([0x0f,0x42,0x40]), duration=Buffer.alloc(4);duration.writeFloatBE(2500);
  const info=ebml([0x15,0x49,0xa9,0x66],Buffer.concat([ebml([0x2a,0xd7,0xb1],scale),ebml([0x44,0x89],duration)]));
  const video=ebml([0xe0],Buffer.concat([ebml([0xb0],Buffer.from([0x04,0x38])),ebml([0xba],Buffer.from([0x07,0x80]))]));
  const tracks=ebml([0x16,0x54,0xae,0x6b],ebml([0xae],video));
  const header=ebml([0x1a,0x45,0xdf,0xa3],Buffer.from([0x42,0x82,0x84,0x77,0x65,0x62,0x6d]));
  return Buffer.concat([header,Buffer.from([0x18,0x53,0x80,0x67,0x01,0xff,0xff,0xff,0xff,0xff,0xff,0xff]),info,tracks,Buffer.from([0x1f,0x43,0xb6,0x75,0x80])]);
}
const gif=Buffer.concat([Buffer.from('GIF89a'),Buffer.from([0x40,0x01,0xf0,0x00]),Buffer.alloc(20)]);
const png=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),u32(13),Buffer.from('IHDR'),u32(800),u32(600),Buffer.alloc(9)]);
const jpg=Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x04,0,0,0xff,0xc0,0x00,0x11,0x08,0x02,0x58,0x03,0x20,0x03,0,0,0,0,0,0,0,0,0,0,0,0,0,0]);

test('media probe reads size and duration from MP4, MOV, WebM, GIF, PNG and JPEG headers',()=>{
  assert.deepEqual(probeMedia(mp4()),{kind:'video',format:'mp4',duration:4,width:1920,height:1080});
  assert.deepEqual(probeMedia(mp4({rotate:true,brand:'qt  '})),{kind:'video',format:'mov',duration:4,width:1080,height:1920});
  assert.equal(probeMedia(mp4({moovLast:true})).width,1920);
  assert.deepEqual(probeMedia(webm()),{kind:'video',format:'webm',width:1080,height:1920,duration:2.5});
  assert.deepEqual(probeMedia(gif),{kind:'image',format:'gif',width:320,height:240});
  assert.deepEqual(probeMedia(png),{kind:'image',format:'png',width:800,height:600});
  assert.deepEqual(probeMedia(jpg),{kind:'image',format:'jpg',width:800,height:600});
  assert.throws(()=>probeMedia(Buffer.from('not a video at all')),/Unsupported media/);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pd-media-'));
  fs.writeFileSync(path.join(dir,'b-hero.mp4'),mp4({moovLast:true}));fs.writeFileSync(path.join(dir,'a-loop.gif'),gif);
  fs.writeFileSync(path.join(dir,'notes.txt'),'x');fs.writeFileSync(path.join(dir,'broken.mov'),'nope nope nope nope');
  const listed=listMedia(dir);
  assert.deepEqual(listed.map(m=>m.name),['a-loop.gif','b-hero.mp4','broken.mov']);
  assert.equal(listed[1].duration,4);assert.equal(listed[1].bytes,fs.statSync(path.join(dir,'b-hero.mp4')).size);
  assert.match(listed[2].error,/Unsupported/);
  assert.equal(probeFile(path.join(dir,'b-hero.mp4')).height,1080);
  fs.rmSync(dir,{recursive:true});
});

export function sandbox({editorType='figma',playback=true,paid=true}={}) {
  const mixed=Symbol('mixed'), nodes=new Map(), listeners=new Map();
  let next=0, messages=[], api;
  function make(type,parent) {
    const n={id:'6:'+ ++next,type,name:type,parent:null,x:0,y:0,width:100,height:100,fills:[],reactions:[],plugin:{},constraints:{horizontal:'MIN',vertical:'MIN'},
      resize(w,h) {const sx=w/this.width, sy=h/this.height;this.width=w;this.height=h;
        for (const c of this.children || []) if (c.constraints && c.constraints.horizontal==='STRETCH') {c.width*=sx;c.height*=sy;}},
      setPluginData(k,v) {this.plugin[k]=v;},getPluginData(k) {return this.plugin[k] || '';},
      async setReactionsAsync(r) {this.reactions=r;},
      async exportAsync() {return Uint8Array.from([137,80,78,71]);},
      remove() {this.removed=true;if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this),1);nodes.delete(this.id);}};
    if (['PAGE','FRAME','SLIDE','GROUP','SECTION','COMPONENT'].includes(type)) {
      n.children=[];
      n.appendChild=c=>{if (c.parent) c.parent.children.splice(c.parent.children.indexOf(c),1);c.parent=n;n.children.push(c);};
      n.insertChild=(i,c)=>{if (c.parent) c.parent.children.splice(c.parent.children.indexOf(c),1);c.parent=n;n.children.splice(i,0,c);};
    }
    Object.defineProperty(n,'absoluteBoundingBox',{get() {let x=this.x,y=this.y;for (let p=this.parent;p && p.type!=='PAGE';p=p.parent) {x+=p.x;y+=p.y;}return {x,y,width:this.width,height:this.height};}});
    if (playback) {
      let settings={autoplay:false,loop:false,muted:false};
      Object.defineProperty(n,'playbackSettings',{get:()=>n.fills.some(p=>p.type==='VIDEO')?{...settings}:undefined,set:v=>{settings={autoplay:!!v.autoplay,loop:!!v.loop,muted:!!v.muted};}});
    }
    nodes.set(n.id,n);
    if (parent) parent.appendChild(n);
    return n;
  }
  const doc={type:'DOCUMENT',id:'0:0',name:'Reel',children:[]}, page=make('PAGE');
  page.parent=doc;doc.children.push(page);page.selection=[];page.loadAsync=async()=>{};
  const videos=[];
  async function open() {
    let ready;const shown=new Promise(done=>ready=done);
    api={fileKey:'reel',editorType,root:doc,currentPage:page,mixed,showUI:ready,commitUndo(){},
      ui:{postMessage:m=>messages.push(m),resize(){}},on:(k,cb)=>listeners.set(k,cb),
      viewport:{center:{x:1000,y:500},scrollAndZoomIntoView(){}},getNodeByIdAsync:async id=>nodes.get(id) || null,
      clientStorage:{keysAsync:async()=>[],setAsync:async()=>{},getAsync:async()=>undefined,deleteAsync:async()=>{}},
      base64Encode:bytes=>Buffer.from(bytes).toString('base64'),base64Decode:s=>Uint8Array.from(Buffer.from(s,'base64')),
      createFrame:()=>make('FRAME',page),createRectangle:()=>make('RECTANGLE',page),
      createImage:bytes=>({hash:'img-'+bytes.length}),
      createVideoAsync:async bytes=>{if (!paid) throw Error('Upgrade to a paid plan');videos.push(bytes.length);return {hash:'vid-'+bytes.length};}};
    vm.runInNewContext(source,{figma:api,__html__:'/* BRIDGE_BOOT */ null',console});
    await shown;
  }
  async function raw(commands,media) {
    const request=String(Math.random());
    await api.ui.onmessage({type:'run',commands,request,media});
    return JSON.parse(JSON.stringify(messages.find(m=>m.type==='result' && m.request===request).result));
  }
  async function run(commands,media) {const r=await raw(commands,media);assert.ok(r.ok,r.error);return r.results;}
  return {open,raw,run,make,page,nodes,videos,get api(){return api;}};
}
const sha=c=>c.repeat(64);

test('one media command frames, swaps and adjusts video without hand-built fills',async()=>{
  const s=sandbox();await s.open();
  const clip=new Uint8Array(5000), src={width:1080,height:1920,duration:6,name:'Teaser'};
  // No target: a new frame at the clip's aspect, centred in view, playing, looping and muted.
  const [frame]=await s.run([{op:'media',media:sha('a'),source:src,width:540}],{[sha('a')]:clip});
  assert.equal(frame.placed,'frame');assert.equal(frame.kind,'video');assert.equal(frame.fit,'cover');assert.equal(frame.name,'Teaser');
  assert.deepEqual([frame.bounds.width,frame.bounds.height],[540,960]);assert.deepEqual([frame.bounds.x,frame.bounds.y],[730,20]);
  assert.deepEqual(frame.playback,{applied:true,autoplay:true,loop:true,muted:true});
  const node=s.nodes.get(frame.id);assert.equal(node.fills[0].videoHash,'vid-5000');assert.equal(node.clipsContent,true);
  // A frame with content gets a media layer behind it that stretches, in auto layout too.
  const card=s.make('FRAME',s.page);card.width=400;card.height=300;card.cornerRadius=24;card.clipsContent=false;card.layoutMode='VERTICAL';
  const title=s.make('RECTANGLE',card);title.name='Title';
  const [layer]=await s.run([{op:'media',media:sha('a'),source:src,into:card.id,focus:'top',onClick:'play-pause',loop:false}]);
  assert.equal(s.videos.length,1,'the second placement reuses the Figma hash');
  assert.equal(layer.placed,'layer');assert.equal(layer.parent.id,card.id);assert.equal(card.children[0].id,layer.id);
  const rect=s.nodes.get(layer.id);
  assert.deepEqual(plain(rect.constraints),{horizontal:'STRETCH',vertical:'STRETCH'});assert.equal(rect.layoutPositioning,'ABSOLUTE');assert.equal(rect.cornerRadius,24);
  assert.equal(rect.fills[0].scaleMode,'CROP');assert.deepEqual(plain(rect.fills[0].videoTransform),[[1,0,0],[0,0.421875,0]]);
  assert.equal(layer.playback.loop,false);assert.equal(layer.playback.autoplay,true);
  assert.equal(rect.reactions[0].actions[0].mediaAction,'TOGGLE_PLAY_PAUSE');assert.equal(rect.reactions[0].actions[0].destinationId,rect.id);
  // Placing into the same frame again swaps the media layer instead of stacking another.
  const [again]=await s.run([{op:'media',media:sha('b'),source:{width:1920,height:1080},into:card.id}],{[sha('b')]:new Uint8Array(7000)});
  assert.equal(again.placed,'swap');assert.equal(again.id,layer.id);assert.equal(rect.fills[0].videoHash,'vid-7000');
  assert.equal(card.children.length,2);
  // Adjust only: filters, fit and playback on the media already there, found through its frame.
  const [tuned]=await s.run([{op:'media',into:card.id,fit:'contain',filters:{exposure:0.2},muted:false}]);
  assert.equal(tuned.placed,'adjusted');assert.equal(tuned.fit,'contain');assert.deepEqual(tuned.filters,{exposure:0.2});
  assert.equal(rect.fills[0].videoTransform,undefined);assert.equal(tuned.playback.muted,false);
  // A rectangle takes a fill; matchAspect resizes it; a GIF becomes an image paint.
  const shape=s.make('RECTANGLE',s.page);shape.width=300;shape.height=300;
  const [filled]=await s.run([{op:'media',media:sha('c'),source:{width:320,height:240},into:shape.id,matchAspect:true}],{[sha('c')]:Uint8Array.from([0x47,0x49,0x46,0x38,0x39,0x61])});
  assert.equal(filled.placed,'fill');assert.equal(filled.kind,'image');assert.equal(shape.height,225);assert.equal(filled.playback,undefined);
  // Text is refused with what to do instead. Unknown fit names fail before anything is made.
  const text=s.make('TEXT',null);
  assert.match((await s.raw([{op:'media',media:sha('a'),into:text.id}])).error,/Text cannot hold video/);
  const before=s.page.children.length;
  assert.match((await s.raw([{op:'media',media:sha('a'),fit:'stretch'}])).error,/fit is cover, contain, crop or tile/);
  assert.equal(s.page.children.length,before,'a failed placement leaves no empty frame');
});

test('media in Slides fills the open slide, and plan limits and missing playback API are explained',async()=>{
  const slides=sandbox({editorType:'slides',playback:false});await slides.open();
  const slide=slides.make('SLIDE',slides.page);slide.width=1920;slide.height=1080;
  slides.page.focusedSlide=slide;
  const [placed]=await slides.run([{op:'media',media:sha('d'),source:{width:1920,height:1080}}],{[sha('d')]:new Uint8Array(10)});
  assert.equal(placed.placed,'layer');assert.equal(placed.parent.id,slide.id);
  assert.deepEqual([placed.bounds.width,placed.bounds.height],[1920,1080]);
  assert.equal(placed.playback.applied,false);assert.match(placed.playback.note,/Prototype panel/);
  const starter=sandbox({paid:false});await starter.open();
  assert.match((await starter.raw([{op:'media',media:sha('e')}],{[sha('e')]:new Uint8Array(10)})).error,/paid Figma plan/);
  assert.match((await starter.raw([{op:'media',media:sha('f')}])).error,/not staged/);
});

test('helper stores media once, streams it to the job that owns it, and gates old panels',async()=>{
  const state=fs.mkdtempSync(path.join('/tmp','pd6-')), port=47000+Math.floor(Math.random()*900);
  const env={...process.env,PITCHDOG_STATE:state,PITCHDOG_PORT:String(port)};
  const server=spawn(process.execPath,[path.join(base,'bridge/server.mjs')],{env,stdio:['ignore','ignore','inherit']});
  try {
    const socket=path.join(state,'agent.sock');
    for (let i=0;i<200 && !fs.existsSync(socket);i++) await sleep(25);
    const call=(route,{json,bytes,headers={},viaPlugin}={})=>new Promise((resolve,reject)=>{
      const opts=viaPlugin?{host:'127.0.0.1',port,path:route,method:'POST'}:{socketPath:socket,path:route,method:'POST'};
      opts.headers=json?{'content-type':'application/json',...headers}:{'content-type':'application/octet-stream','content-length':bytes?bytes.length:0,...headers};
      const req=http.request(opts,res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{
        const body=Buffer.concat(chunks);
        resolve({status:res.statusCode,body,data:res.headers['content-type']?.startsWith('application/json')?JSON.parse(body):null});
      });});
      req.on('error',reject);req.end(json?JSON.stringify(json):bytes);
    });
    const clip=mp4({seconds:3}), id=createHash('sha256').update(clip).digest('hex');
    assert.deepEqual((await call('/media',{headers:{'x-media-sha256':id}})).data,{sha:id,present:false});
    assert.equal((await call('/media',{bytes:clip,headers:{'x-media-sha256':'0'.repeat(64)}})).status,400);
    assert.deepEqual((await call('/media',{bytes:clip,headers:{'x-media-sha256':id}})).data,{sha:id,size:clip.length,present:true});
    assert.equal((await call('/media',{headers:{'x-media-sha256':id}})).data.present,true);
    assert.equal((await call('/media',{bytes:Buffer.alloc(1),headers:{'x-media-sha256':'e'.repeat(64),'content-length':String(101*1024*1024)}}).catch(()=>({status:413}))).status,413);
    const key=fs.readFileSync(path.join(state,'device-key'),'utf8').trim(), auth={authorization:'Bearer '+key};
    const plugin=(route,json)=>call(route,{json,headers:auth,viaPlugin:true});
    const old=(await plugin('/connect',{editor:'figma',name:'Old panel',version:'5.0.0',protocol:4,fileKey:'old'})).data;
    const command={op:'media',media:id,source:{width:1920,height:1080}};
    const refused=await call('/run',{json:{file:old.id,commands:[command]}});
    assert.equal(refused.status,409);assert.match(refused.data.error,/v6/);
    const unknown=await call('/run',{json:{file:old.id,commands:[{...command,media:'f'.repeat(64)}]}});
    assert.match(unknown.data.error,/Media unavailable/);
    const file=(await plugin('/connect',{editor:'figma',name:'Reel',version:'6.0.0',protocol:4,fileKey:'reel'})).data;
    const queued=(await call('/run',{json:{file:file.id,commands:[command],detach:true,requestId:'place-1'}})).data;
    const job=(await plugin('/poll',file)).data.job;
    assert.deepEqual(job.media,[id]);
    assert.equal((await plugin('/ack',{...file,jobId:job.id,offer:job.offer})).data.go,true);
    assert.equal((await plugin('/media',{...file,jobId:job.id,sha:'f'.repeat(64)})).status,403);
    const fetched=await plugin('/media',{...file,jobId:job.id,sha:id});
    assert.equal(fetched.status,200);assert.ok(fetched.body.equals(clip));
    await plugin('/result',{...file,jobId:job.id,result:{ok:true,results:[{id:'1:2',placed:'frame'}]}});
    const done=(await call('/job',{json:{id:queued.id}})).data;
    assert.equal(done.result.results[0].placed,'frame');
  } finally {server.kill();fs.rmSync(state,{recursive:true,force:true});}
});
