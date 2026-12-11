import assert from 'node:assert/strict';
import test from 'node:test';
import {sandbox} from './v6.mjs';

async function deck() {
  const s=sandbox({editorType:'slides'});await s.open();
  const first=s.make('SLIDE',s.page),last=s.make('SLIDE',s.page);
  s.api.getSlideGrid=()=>[[first],[last]];
  const video='9'.repeat(64),poster='8'.repeat(64);
  const add=async parent=>{
    const node=s.make('RECTANGLE',parent);
    await s.run([{op:'media',into:node.id,media:video,poster,muted:true,loop:true,autoplay:false}],
      {[video]:new Uint8Array(10),[poster]:new Uint8Array([137,80,78,71])});
    return node;
  };
  return {s,first,last,add};
}

test('poster scan and switch preserve custom fills, playback flags, undo and proofs',async()=>{
  const {s,first,last,add}=await deck();
  const a=await add(first),b=await add(last),unrelated=s.make('RECTANGLE',last);
  unrelated.fills=[{type:'VIDEO',videoHash:'other'}];
  a.fills=[{type:'SOLID',color:{r:1,g:0,b:0}},...a.fills];
  const original=JSON.stringify(a.fills);
  let undo=0;s.api.commitUndo=()=>undo++;
  const [report]=await s.run([{op:'posterStatus'}]);
  assert.equal(report.pairs,2);assert.equal(report.videos,2);assert.equal(undo,0);
  const cmd={op:'switchPosters',show:'stills'};
  const wrong=await s.raw([{...cmd,expectCount:3}]);
  assert.equal(wrong.ok,false);assert.equal(undo,0);assert.equal(JSON.stringify(a.fills),original);
  const changed=await s.raw([{...cmd,expectCount:2}]);
  assert.equal(changed.results[0].stills,2);assert.equal(changed.proofTargets.length,2);
  assert.equal(changed.review.layers.length,2);assert.equal(undo,1);
  assert.equal(a.fills[1].visible,false);assert.equal(b.fills[1].visible,true);
  assert.equal((await s.run([cmd]))[0].changed,0);assert.equal(undo,1);
  a.playbackSettings={muted:false,loop:false,autoplay:true};
  const [one]=await s.run([{op:'switchPosters',show:'videos',root:first.id}]);
  assert.equal(one.changed,1);assert.equal(one.unverified,0);
  assert.equal(a.playbackSettings.muted,true);assert.equal(a.playbackSettings.autoplay,false);
  assert.equal(JSON.stringify(a.fills),original);assert.equal(b.fills[1].visible,true);
  assert.equal(unrelated.fills[0].videoHash,'other');
});

test('poster scan skips locked and hidden subtrees, instances and damaged pairs',async()=>{
  const {s,first,add}=await deck();
  const box=s.make('FRAME',first);
  const locked=await add(box);box.locked=true;
  const hidden=await add(first);hidden.visible=false;
  const instance=await add(first);instance.type='INSTANCE';
  const damaged=await add(first);damaged.fills=damaged.fills.slice(0,1);
  const [r]=await s.run([{op:'switchPosters',show:'stills'}]);
  assert.equal(r.skipped,3);assert.equal(r.broken,1);assert.equal(r.changed,0);
  assert.equal(locked.fills[0].visible,true);assert.equal(r.issues[0].id,damaged.id);
  assert.equal((await s.raw([{op:'switchPosters',show:'stills',root:locked.id}])).ok,false);
});

test('a rejected poster switch restores earlier changes on other slides',async()=>{
  const {s,first,last,add}=await deck();
  const a=await add(first),b=await add(last);
  const before=JSON.stringify([a.fills,b.fills]);
  let state=a.fills;
  Object.defineProperty(a,'fills',{get:()=>state,set:value=>{
    if (value[0].visible===false) throw Error('Simulated editor refusal');
    state=value;
  }});
  const failure=await s.raw([{op:'switchPosters',show:'stills'}]);
  assert.equal(failure.ok,false);assert.match(failure.error,/restored/);
  assert.equal(JSON.stringify([a.fills,b.fills]),before);
});

test('guide walks native reveal targets in explicit or spatial order without slide copies',async()=>{
  const {s,first,last}=await deck();
  const a=s.make('TEXT',first),b=s.make('RECTANGLE',first);
  a.y=200;b.y=50;s.page.selection=[a,b];
  const [guide,ordered]=await s.run([{op:'revealGuide'},{op:'revealGuide',ids:[a.id,b.id]}]);
  assert.deepEqual(guide.steps.map(n=>n.id),[b.id,a.id]);
  assert.deepEqual(ordered.steps.map(n=>n.id),[a.id,b.id]);
  const cmd={op:'selectReveal',slide:first.id,id:b.id};
  const r=await s.raw([cmd]);assert.ok(r.ok,r.error);
  assert.equal(s.page.selection[0],b);assert.equal(s.page.focusedSlide,first);assert.equal(s.api.viewport.slidesView,'single-slide');
  s.api.viewport.slidesView='grid';await s.run([{op:'focus',id:last.id}]);
  assert.equal(s.api.viewport.slidesView,'single-slide');assert.equal(s.page.focusedSlide,last);
  assert.equal(r.proofTargets,undefined);assert.equal(s.page.children.length,2);
  last.appendChild(b);assert.match((await s.raw([cmd])).error,/moved/);
  assert.equal((await s.raw([{op:'revealGuide',ids:[a.id,b.id]}])).ok,false);
  a.locked=true;assert.equal((await s.raw([{op:'revealGuide',ids:[a.id]}])).ok,false);
});
