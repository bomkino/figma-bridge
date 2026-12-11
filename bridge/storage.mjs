import fs from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {stateDir} from './shared.mjs';

export const retention = 15 * 60 * 1000;
const directories = Object.fromEntries(['sessions','receipts','assets','history'].map(name=>{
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
  if (ids.size>32 || size>12*1024*1024) throw Error('Choose up to 32 assets totaling at most 12 MiB');
  return [...ids];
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
