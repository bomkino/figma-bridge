import {agent} from './shared.mjs';
import fs from 'node:fs';
import {isDeepStrictEqual} from 'node:util';

// Format 2 adds style fields and token and style names. Comparing with format 1 uses the fields both share.
const format='pitchdog-handoff/2', formats=new Set(['pitchdog-handoff/1',format]);
const firstFields=new Set(['id','type','name','parent','bounds','text','textTruncated','layout','component','tokens']);
export async function capture(file,root,output) {
  if (!file || !root || !output) throw Error('Usage: pitchdog snapshot FILE ROOT OUTPUT.json');
  const id=(await agent('/resolve',{file})).id;
  const started=new Date().toISOString();
  const layers=[],seen=new Set();
  let target, size, identity, next=0;
  const variables={}, styles={};
  do {
    const r=await agent('/run',{file:id,commands:[{op:'handoff',root:target?.id || root,limit:200,offset:next}]});
    if (!r.ok) throw Error(r.error);
    const page=r.results[0];
    if (!target) {
      target=page.root;size=page.total;
      identity=page.file.fileKey?{fileKey:page.file.fileKey}:{connection:id};
    }
    if (page.total!==size || page.root.id!==target.id || page.offset!==next) throw Error('Scope changed during capture. Run the snapshot again.');
    for (const layer of page.layers) {
      if (seen.has(layer.id)) throw Error('Layer order changed during capture. Run the snapshot again.');
      seen.add(layer.id);layers.push(layer);
    }
    Object.assign(variables,page.variables);Object.assign(styles,page.styles);
    next=page.next;
  } while (next!==null);
  if (layers.length!==size) throw Error('Incomplete snapshot. Run the snapshot again.');
  const data={format,identity,root:target.id,started,finished:new Date().toISOString(),variables,styles,layers};
  const fd=fs.openSync(output,'wx',0o600);
  try {fs.writeFileSync(fd,JSON.stringify(data,null,2)+'\n');}
  catch(error) {fs.unlinkSync(output);throw error;}
  finally {fs.closeSync(fd);}
  return {output,layers:size};
}

function readSnapshot(path) {
  const data=JSON.parse(fs.readFileSync(path,'utf8'));
  if (!formats.has(data?.format) || !data.identity || !(data.identity.fileKey || data.identity.connection) || !data.root ||
      !Array.isArray(data.layers) || data.layers.length>20001) throw Error('Expected a pitchdog snapshot');
  const index=new Map();
  for (const layer of data.layers) {
    if (!layer || typeof layer.id!=='string' || index.has(layer.id)) throw Error('Invalid or duplicate snapshot layer ID');
    index.set(layer.id,layer);
  }
  if (!index.has(data.root)) throw Error('Snapshot root missing');
  return {data,index};
}
export function compare(beforePath,afterPath) {
  const before=readSnapshot(beforePath),after=readSnapshot(afterPath);
  if (!isDeepStrictEqual(before.data.identity,after.data.identity) || before.data.root!==after.data.root) throw Error('Choose snapshots from the same file and root.');
  const added=[],removed=[],changed=[], shared=before.data.format===after.data.format ? null : firstFields;
  for (const [id,layer] of before.index) {
    const now=after.index.get(id);
    if (!now) {removed.push({id,name:layer.name});continue;}
    const properties=[];
    for (const key of new Set([...Object.keys(layer),...Object.keys(now)])) {
      if (shared && !shared.has(key)) continue;
      if (!isDeepStrictEqual(layer[key],now[key])) properties.push({field:key,before:layer[key]??null,after:now[key]??null});
    }
    if (properties.length) changed.push({id,name:now.name,properties});
  }
  for (const [id,layer] of after.index) if (!before.index.has(id)) added.push({id,name:layer.name});
  return {root:before.data.root,added,removed,changed,...(shared?{note:'Compared the fields both snapshot formats share.'}:{})};
}
