import fs from 'node:fs';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {stateDir} from './shared.mjs';

export const retention = 15 * 60 * 1000;
const directories = Object.fromEntries(['sessions','receipts','assets','history','media','proofs'].map(name=>{
  const dir=join(stateDir,name);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  return [name,dir];
}));
export function save(kind,id,value) {
  const path=join(directories[kind],id);
  fs.writeFileSync(path+'.tmp',JSON.stringify(value),{mode:0o600});
  fs.renameSync(path+'.tmp',path);
}
export function remove(kind,id) { fs.rmSync(join(directories[kind],id),{force:true}); }
export function restore(kind) {
  const entries=[];
  for (const id of fs.readdirSync(directories[kind])) {
    if (id.endsWith('.tmp')) {remove(kind,id);continue;}
    entries.push(JSON.parse(fs.readFileSync(join(directories[kind],id),'utf8')));
  }
  return entries;
}

// The agent supplies bytes over the private socket. Only an active job may fetch its declared assets.
const assetBudget=64*1024*1024, assetLimit=6*1024*1024;
const assetIndex=new Map();
let totalBytes=0;
for (const sha of fs.readdirSync(directories.assets)) {
  if (!/^[a-f0-9]{64}$/.test(sha)) {if (sha.endsWith('.tmp')) remove('assets',sha);continue;}
  const stat=fs.statSync(join(directories.assets,sha));
  assetIndex.set(sha,{size:stat.size,time:stat.mtimeMs});totalBytes+=stat.size;
}
export function assetSize(sha) {return assetIndex.get(sha)?.size;}
export function putAsset(sha,data,pinned) {
  if (!/^[a-f0-9]{64}$/.test(sha) || typeof sha!=='string') throw Error('Expected a SHA-256 asset ID');
  const existing=assetIndex.get(sha);
  if (existing) {existing.time=Date.now();return {sha,size:existing.size,present:true};}
  if (data===undefined) return {sha,present:false};
  if (typeof data!=='string' || data.length>Math.ceil(assetLimit/3)*4) throw Error('Asset exceeds 6 MiB');
  const bytes=Buffer.from(data,'base64');
  if (bytes.length>assetLimit || bytes.toString('base64')!==data || createHash('sha256').update(bytes).digest('hex')!==sha) throw Error('Asset content does not match its ID');
  for (const [id,item] of [...assetIndex].sort((a,b)=>a[1].time-b[1].time)) {
    if (totalBytes+bytes.length<=assetBudget) break;
    if (pinned.has(id)) continue;
    remove('assets',id);assetIndex.delete(id);totalBytes-=item.size;
  }
  if (totalBytes+bytes.length>assetBudget) throw Error('Asset cache is busy. Try again after queued jobs finish.');
  const path=join(directories.assets,sha);
  fs.writeFileSync(path+'.tmp',bytes,{mode:0o600});fs.renameSync(path+'.tmp',path);
  assetIndex.set(sha,{size:bytes.length,time:Date.now()});totalBytes+=bytes.length;
  return {sha,size:bytes.length,present:true};
}
export function readAsset(sha) {
  if (!assetIndex.has(sha)) throw Error('Register this asset again');
  assetIndex.get(sha).time=Date.now();
  return fs.readFileSync(join(directories.assets,sha),'base64');
}
export function jobAssets(commands) {
  const ids=new Set();
  for (const c of commands) {
    if (c?.op==='imageFill' && c.asset!==undefined) ids.add(c.asset);
    if (c?.op==='script') {
      ids.add(c.source);
      if (c.attachments!==undefined && (!c.attachments || typeof c.attachments!=='object' || Array.isArray(c.attachments))) throw Error('Expected named attachments');
      for (const [name,id] of Object.entries(c.attachments || {})) {
        if (!/^[A-Za-z0-9_.-]{1,80}$/.test(name)) throw Error('Invalid attachment name');
        ids.add(id);
      }
    }
  }
  let size=0;
  for (const id of ids) {
    if (!assetIndex.has(id)) throw Error('Asset unavailable. Register the file with pitchdog asset.');
    size+=assetSize(id);
  }
  if (ids.size>101 || size>48*1024*1024) throw Error('Choose up to 101 assets totaling at most 48 MiB');
  return [...ids];
}

// Motion media is too large for base64 JSON. It streams in once, is stored by SHA-256 and streams out raw.
export const mediaLimit=100*1024*1024;
const mediaBudget=1024*1024*1024, mediaAge=24*60*60*1000;
const mediaIndex=new Map();
let mediaBytes=0;
for (const sha of fs.readdirSync(directories.media)) {
  if (!/^[a-f0-9]{64}$/.test(sha)) {remove('media',sha);continue;}
  const stat=fs.statSync(join(directories.media,sha));
  mediaIndex.set(sha,{size:stat.size,time:stat.mtimeMs});mediaBytes+=stat.size;
}
export function hasMedia(sha) {const item=mediaIndex.get(sha);if (item) item.time=Date.now();return !!item;}
export function mediaInfo(sha) {return mediaIndex.get(sha);}
export function mediaPath(sha) {
  if (!mediaIndex.has(sha)) throw Error('Media unavailable. Upload the file again.');
  mediaIndex.get(sha).time=Date.now();
  return join(directories.media,sha);
}
function pruneMedia(incoming,pinned) {
  const now=Date.now();
  for (const [id,item] of [...mediaIndex].sort((a,b)=>a[1].time-b[1].time)) {
    if (pinned.has(id)) continue;
    if (now-item.time<mediaAge && mediaBytes+incoming<=mediaBudget) break;
    remove('media',id);mediaIndex.delete(id);mediaBytes-=item.size;
  }
}
// Resolves to {sha,size,present}. With an expected SHA already stored, the body is drained unread.
export function putMedia(stream,expected,pinned=new Set()) {
  if (expected!==undefined && !/^[a-f0-9]{64}$/.test(expected)) return Promise.reject(Error('Expected a SHA-256 media ID'));
  if (expected && hasMedia(expected)) {stream.resume();return Promise.resolve({sha:expected,size:mediaIndex.get(expected).size,present:true});}
  const declared=Number(stream.headers?.['content-length']);
  if (declared>mediaLimit) {stream.resume();return Promise.reject(Error('Media exceeds 100 MiB, the Figma limit. Export a smaller file.'));}
  pruneMedia(declared || 0,pinned);
  const tmp=join(directories.media,randomUUID()+'.tmp'), out=fs.createWriteStream(tmp,{mode:0o600}), hash=createHash('sha256');
  let size=0;
  return new Promise((resolve,reject)=>{
    const fail=error=>{stream.unpipe?.(out);out.destroy();fs.rmSync(tmp,{force:true});stream.resume();reject(error);};
    stream.on('data',chunk=>{
      size+=chunk.length;hash.update(chunk);
      if (size>mediaLimit) fail(Error('Media exceeds 100 MiB, the Figma limit. Export a smaller file.'));
    });
    stream.on('error',fail);out.on('error',fail);
    out.on('finish',()=>{
      if (size>mediaLimit) return;
      const sha=hash.digest('hex');
      if (!size) {fs.rmSync(tmp,{force:true});return reject(Error(expected?'Media not uploaded yet':'Expected media bytes'));}
      if (expected && sha!==expected) {fs.rmSync(tmp,{force:true});return reject(Error('Media content does not match its ID'));}
      if (mediaIndex.has(sha)) {fs.rmSync(tmp,{force:true});mediaIndex.get(sha).time=Date.now();return resolve({sha,size,present:true});}
      fs.renameSync(tmp,join(directories.media,sha));
      mediaIndex.set(sha,{size,time:Date.now()});mediaBytes+=size;
      resolve({sha,size,present:true});
    });
    stream.pipe(out);
  });
}
export function jobMedia(commands) {
  const ids=new Set();
  for (const c of commands) if (c?.op==='media') for (const id of [c.media,c.poster]) {
    if (id===undefined || id===null) continue;
    if (typeof id!=='string' || !mediaIndex.has(id)) throw Error('Media unavailable. Upload it with pitchdog_media or pitchdog media.');
    ids.add(id);
  }
  if (ids.size>200) throw Error('Place up to 100 media files and their posters per job');
  return [...ids];
}

// Proofs are local, job-scoped PNGs. No filename or filesystem path comes from a panel.
const proofIndex=new Map();
let proofBytes=0;
for (const name of fs.readdirSync(directories.proofs)) {
  if (!/^[a-f0-9-]{36}-\d+\.png$/.test(name)) continue;
  const path=join(directories.proofs,name),stat=fs.statSync(path);
  proofIndex.set(path,{size:stat.size,time:stat.mtimeMs});proofBytes+=stat.size;
}
let nextTrim=0;
export function trimProofs(incoming=0) {
  const now=Date.now();
  if (now<nextTrim && proofBytes+incoming<=512*1024*1024) return;
  nextTrim=now+60000;
  for (const [path,item] of [...proofIndex].sort((a,b)=>a[1].time-b[1].time)) {
    if (now-item.time<7*86400000 && proofBytes+incoming<=512*1024*1024) break;
    if (now-item.time<retention) break;
    fs.rmSync(path,{force:true});proofIndex.delete(path);proofBytes-=item.size;
  }
}
export function saveProof(job,index,data) {
  if (typeof data!=='string' || data.length>11000000 || !/^[a-f0-9-]{36}$/.test(job) || !Number.isSafeInteger(index)) throw Error('Invalid slide proof');
  const png=Buffer.from(data,'base64');
  if (png.length<24 || png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a') throw Error('Expected a PNG proof');
  trimProofs(png.length);
  if (proofBytes+png.length>512*1024*1024) throw Error('Proof cache full. Earlier proofs remain available.');
  const path=join(directories.proofs,job+'-'+index+'.png');
  fs.writeFileSync(path,png,{mode:0o600,flag:'wx'});
  proofIndex.set(path,{size:png.length,time:Date.now()});proofBytes+=png.length;
  return path;
}

// Keep large results out of memory. A replay reads only the requested receipt.
const outputIndex=new Map();
const outputDir=join(stateDir,'outputs');
fs.mkdirSync(outputDir,{recursive:true,mode:0o700});
let outputBytes=0;
for (const id of fs.readdirSync(outputDir)) {
  const path=join(outputDir,id);
  if (id.endsWith('.tmp')) {fs.rmSync(path);continue;}
  const bytes=fs.statSync(path).size;outputIndex.set(id,bytes);outputBytes+=bytes;
}
export function spool(id,json) {
  const size=Buffer.byteLength(json),old=outputIndex.get(id) || 0;
  if (outputBytes-old+size>128*1024*1024) return false;
  const path=join(outputDir,id);
  fs.writeFileSync(path+'.tmp',json,{mode:0o600});fs.renameSync(path+'.tmp',path);
  outputBytes+=size-old;outputIndex.set(id,size);return true;
}
export function resultOf(r) {
  return r.spooled?JSON.parse(fs.readFileSync(join(outputDir,r.id),'utf8')):r.value;
}
export function trimOutputs(live) {
  for (const [id,size] of outputIndex) {
    if (live.get(id)?.spooled || live.get(id)?.state==='running') continue;
    fs.rmSync(join(outputDir,id),{force:true});outputBytes-=size;outputIndex.delete(id);
  }
}
