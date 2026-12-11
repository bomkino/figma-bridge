import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import {sandbox} from './v6.mjs';
import {probeMedia} from '../bridge/media.mjs';
import {version} from '../bridge/shared.mjs';

test('published panel and helper versions match, including the compact release control',()=>{
  const code=fs.readFileSync(new URL('../plugin/code.js',import.meta.url),'utf8');
  assert.ok(code.includes("const version='"+version+"'"));
  assert.match(code,/releases\/tag\/v/);
  assert.match(code,/resize\(192,52\)/);
});

test('WebP headers cover lossy, lossless and alpha, rejecting animation and truncation',()=>{
  const bytes=Buffer.alloc(30);
  bytes.write('RIFF');bytes.write('WEBPVP8X',8);bytes.writeUIntLE(299,24,3);bytes.writeUIntLE(129,27,3);
  assert.deepEqual(probeMedia(bytes),{kind:'image',format:'webp',width:300,height:130});
  bytes[20]=2;assert.throws(()=>probeMedia(bytes),/Animated/);
  bytes.write('VP8L',12);bytes[20]=47;bytes.writeUInt32LE(299+(129<<14),21);
  assert.equal(probeMedia(bytes).height,130);
  bytes.write('VP8 ',12);bytes.writeUIntLE(0x2a019d,23,3);bytes.writeUInt16LE(980,26);bytes.writeUInt16LE(240,28);
  assert.equal(probeMedia(bytes).width,980);
  assert.throws(()=>probeMedia(bytes.subarray(0,23)),/truncated/);
});

test('a fill setter that resets playback cannot erase user settings during a swap',async()=>{
  const s=sandbox();await s.open();
  const layer=s.make('RECTANGLE',s.page),a='a'.repeat(64),b='b'.repeat(64),still='c'.repeat(64);
  let fills=[];
  Object.defineProperty(layer,'fills',{get:()=>fills,set:v=>{fills=v;layer.playbackSettings={muted:false,loop:false,autoplay:true};}});
  const crop={x:.1,y:.1,width:.7,height:.7};
  await s.run([{op:'media',into:layer.id,media:a,crop,filters:{exposure:.4},poster:still}],{[a]:new Uint8Array(200),[still]:Uint8Array.from([137,80,78,71])});
  layer.playbackSettings={loop:true,autoplay:false,muted:true};
  const [swap]=await s.run([{op:'media',into:layer.id,media:b}],{[b]:new Uint8Array(201)});
  assert.deepEqual(swap.playback,{applied:true,autoplay:false,loop:true,muted:true});
  assert.equal(swap.poster.showing,'video');assert.equal(fills.length,2);
  assert.equal(fills[0].filters.exposure,.4);assert.equal(fills[0].videoTransform[1][1],.7);
  await s.run([{op:'media',into:layer.id,showPoster:true}]);
  assert.equal(fills[0].visible,false);assert.equal(fills[1].visible,true);
  assert.equal(fills[1].imageTransform[0][0],.7);
  await s.run([{op:'media',into:layer.id,poster:null}]);
  assert.equal(fills.length,1);assert.equal(fills[0].visible,true);
  assert.equal(s.page.children.length,1);
});

test('slide-relative position recovers a 96 px offset and refuses ambiguous aliases',async()=>{
  const s=sandbox({editorType:'slides'});await s.open();
  const slide=s.make('SLIDE',s.page);slide.x=400;slide.y=1000;
  const a=s.make('RECTANGLE',slide);a.x=32;a.y=110;
  const q={op:'locate',root:slide.id,x:32,y:14,where:{type:'RECTANGLE'}};
  const r=await s.raw([{...q,as:'hit'},{op:'update',id:'@hit',props:{name:'Found'}}]);
  assert.equal(r.results[0].id,a.id);assert.equal(r.results[0].matches[0].dy,96);
  assert.equal(a.name,'Found');assert.equal(r.proofTargets.length,1);
  const b=s.make('RECTANGLE',slide);b.x=32;b.y=110;
  assert.equal((await s.run([q]))[0].ambiguous,true);
  assert.equal((await s.raw([{...q,as:'hit'},{op:'delete',id:'@hit'}])).ok,false);
  assert.equal((await s.run([{...q,tolerance:10}]))[0].count,0);
});

test('named versions require confirmation before writes and file links never change access',async()=>{
  const s=sandbox({editorType:'slides'});await s.open();
  const cmd={op:'version',title:'Before the pass'}, node=s.make('RECTANGLE',s.page);
  s.api.saveVersionHistoryAsync=async()=>null;
  assert.equal((await s.raw([cmd,{op:'delete',id:node.id}])).ok,false);
  assert.ok(!node.removed);
  s.api.saveVersionHistoryAsync=async title=>({id:title});
  const [v,link]=await s.run([cmd,{op:'fileLink'}]);
  assert.equal(v.versionId,cmd.title);assert.equal(link.url,'https://www.figma.com/slides/reel');
});

test('staged builds keep the final slide intact and remove partial copies if transitions fail',async()=>{
  const s=sandbox({editorType:'slides'});await s.open();
  const row=s.make('FRAME',s.page),slide=s.make('SLIDE',row);
  const a=s.make('RECTANGLE',slide),b=s.make('TEXT',slide);
  a.opacity=b.opacity=1;
  let fail=false;
  slide.clone=()=>{
    const n=s.make('SLIDE',row);
    for (const c of slide.children) s.make(c.type,n).opacity=c.opacity;
    n.setSlideTransition=v=>{if(fail) throw Error('No transitions');n.transition=v;};
    return n;
  };
  const cmd={op:'build',id:slide.id,steps:[a.id,b.id]};
  const r=await s.raw([cmd]);assert.ok(r.ok,r.error);
  assert.equal(row.children.length,3);assert.equal(row.children[2],slide);
  assert.deepEqual(row.children.map(n=>n.children.map(x=>x.opacity)),[[0,0],[1,0],[1,1]]);
  assert.equal(row.children[0].transition.style,'SMART_ANIMATE');
  assert.equal(r.proofTargets.length,3);
  fail=true;assert.equal((await s.raw([cmd])).ok,false);assert.equal(row.children.length,3);
});
