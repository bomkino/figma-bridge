import {saveProof,trimProofs,save,remove,restore,retention,putAsset,readAsset,jobAssets,spool,resultOf,trimOutputs,putMedia,hasMedia,mediaPath,mediaInfo,jobMedia} from './storage.mjs';
import http from 'node:http';
import fs from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomInt, randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { stateDir, socketPath, port, maxBytes, agent, version, atLeast, reads as readOps } from './shared.mjs';

process.umask(0o077);
fs.mkdirSync(stateDir, {recursive: true, mode: 0o700});
const keyFile = join(stateDir, 'device-key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), {flag:'wx', mode:0o600});
const key = fs.readFileSync(keyFile, 'utf8').trim();
const files = new Map();
// A reopened panel gets a new connection ID. Remember retired IDs by file key so an agent's earlier target keeps working.
const retired = new Map();
function retire(file) {
  if (!file.fileKey) return;
  retired.set(file.id,{fileKey:file.fileKey,at:Date.now()});
  if (retired.size>512) retired.delete(retired.keys().next().value);
}
let pairing;
const requests = new Map();
const approvalAlphabet='23456789ABCDEFGHJKMNPQRSTVWXYZ';
function openRequests() {
  for (const [id,r] of requests) if (Date.now()-r.seen>20000) requests.delete(id);
  return [...requests.values()];
}
const capacity=Number(process.env.PITCHDOG_CAPACITY || 32);
if (!Number.isInteger(capacity) || capacity<1 || capacity>256) throw Error('PITCHDOG_CAPACITY must be 1–256');
const recent=new Map(), records=new Map();
const terminal=r=>!['queued','offered','running'].includes(r.state);
const recordKey=(file,id)=>JSON.stringify([file,id]);
function writeRecord(r) {
  if (r.transient) return;
  save('receipts',r.id,r);
  records.set(r.id,r);
  recent.set(recordKey(r.file,r.requestId),r);
}
function forgetRecord(r) {
  remove('receipts',r.id);records.delete(r.id);recent.delete(recordKey(r.file,r.requestId));
}
function complete(r,state,status,value) {
  if (r.transient) {r.state=state;return;}
  if (value?.review && Array.isArray(value.review.layers) && Array.isArray(value.review.receipts)) {
    const layers=value.review.layers.filter(n=>typeof n?.id==='string' && typeof n.op==='string').slice(0,100);
    const receipts=value.review.receipts.filter(id=>typeof id==='string' && /^edit-[a-z0-9-]+$/.test(id)).slice(0,100);
    r.review={layers:layers.map(n=>({id:n.id.slice(0,160),op:n.op.slice(0,24)})),receipts,opaque:value.review.opaque===true};
  }
  const json=JSON.stringify(value);
  let stored=value, storedStatus=status;
  if (Buffer.byteLength(json)>4096) {
    if (spool(r.id,json)) {r.spooled=true;stored=undefined;}
    else {stored={error:'Job finished, but the local result store is full. Inspect the canvas before repeating an edit.'};storedStatus=507;}
  }
  Object.assign(r,{state,status:storedStatus,value:stored,finished:Date.now(),until:Date.now()+retention});
  writeRecord(r);archiveJob(r);
}
function trackSession(f) {
  const {id,secret,name,editor,page,fileKey,paused,pauseRevision,seen,protocol,version}=f;
  save('sessions',id,{id,secret,name,editor,page,fileKey,paused,pauseRevision,seen,protocol,version});
  f.checkpoint=Date.now();
}
const historyWindow=7*24*60*60*1000, historyLimit=1000;
const archive=new Map(restore('history').map(entry=>[entry.id,entry]));
function archiveJob(r) {
  if (r.transient || r.actor==='Connection check') return;
  const item={...jobInfo(r),fileKey:r.fileKey || null,fileName:r.fileName};
  save('history',r.id,item);archive.set(r.id,item);
  if (archive.size>historyLimit) pruneHistory();
}
function pruneHistory() {
  const sorted=[...archive.values()].sort((a,b)=>b.finished-a.finished);
  for (let i=0;i<sorted.length;i++) {
    const e=sorted[i];
    if (i<historyLimit && e.finished>Date.now()-historyWindow) continue;
    remove('history',e.id);archive.delete(e.id);
  }
}
function historyPage(file,data) {
  const offset=Math.max(0,Math.min(historyLimit,Number(data.offset)||0));
  const limit=Math.max(1,Math.min(100,Number(data.limit)||25));
  const search=String(data.search || '').trim().toLowerCase();
  const items=[...archive.values()].filter(e=>(!file || e.file===file.id || (file.fileKey && e.fileKey===file.fileKey)) &&
    (!search || [e.actor,e.label,e.state,e.fileName].some(text=>text?.toLowerCase().includes(search)))).sort((a,b)=>b.finished-a.finished);
  return {total:items.length,offset,jobs:items.slice(offset,offset+limit).map(j=>({...j,resultAvailable:!!records.get(j.id) && records.get(j.id).until>Date.now()}))};
}

const digest = value => createHash('sha256').update(String(value)).digest();
const equal = (a, b) => timingSafeEqual(digest(a), digest(b));
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function send(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
  res.end(JSON.stringify(value));
}
// The panel sets its type in the studio's own fonts. The helper serves the two governed files unchanged.
const fonts = new Map();
function sendFont(res, name) {
  if (!fonts.has(name)) {
    try {fonts.set(name, fs.readFileSync(new URL('./fonts/' + name + '.woff2', import.meta.url)));}
    catch {fail(404, 'Font not installed. Run Install.command again.');}
  }
  const data = fonts.get(name);
  res.writeHead(200, {'Content-Type':'font/woff2','Content-Length':data.length,'Cache-Control':'public, max-age=86400'});
  res.end(data);
}
async function body(req) {
  if (req.method !== 'POST') fail(405, 'POST required');
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, 'JSON required');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) fail(413, 'Payload exceeds 12 MiB');
    chunks.push(chunk);
  }
  try {
    const obj = JSON.parse(Buffer.concat(chunks).toString());
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error();
    return obj;
  } catch { fail(400, 'Expected a JSON object'); }
}
function handler(fn) {
  return (req, res) => Promise.resolve(fn(req, res)).catch(error => send(res, error.status || 500, {error:error.message}));
}
function jobInfo(r) {
  return {id:r.id,requestId:r.requestId,file:r.file,actor:r.actor,label:r.label,state:r.state,queuedAt:r.queuedAt,started:r.started,finished:r.finished,deadline:r.deadline,review:r.review};
}
function addWaiter(file,job,res) {
  if (job.waiters.size>=16) fail(429,'Too many callers waiting for one job');
  job.waiters.add(res);
  res.once('close',()=>{
    job.waiters.delete(res);
    if (!job.detached && !job.waiters.size && ['queued','offered'].includes(job.r.state)) finishJob(file,job,'cancelled',499,{error:'Caller left before dispatch.'});
  });
}
function info(file) {
  return {id:file.id,short:file.id.slice(0,8),name:file.name,editor:file.editor,page:file.page,protocol:file.protocol||1,version:file.version || null,fileKey:file.fileKey||null,paused:!!file.paused,pauseRevision:file.pauseRevision || 0,
    lastSeen:file.seen,busy:!!file.job,queued:file.queue.length,current:file.job?jobInfo(file.job.r):null,lastCheck:file.lastCheck||null,
    selection:file.selection || null};
}
// Selection arrives with each poll and on every change. Keep a bounded, plain summary.
function readSelection(value) {
  if (!value || typeof value!=='object' || !Array.isArray(value.layers)) return;
  const layers=value.layers.slice(0,20).filter(n=>n && typeof n.id==='string').map(n=>({id:n.id.slice(0,160),type:String(n.type || '').slice(0,40),name:String(n.name || '').slice(0,200)}));
  const count=Number.isInteger(value.count) && value.count>=layers.length ? value.count : layers.length;
  return {count,layers};
}
const listing=()=>[...files.values()].map(f=>f.name+' ('+f.id.slice(0,8)+')').join(', ');
function resolveFile(target) {
  // With exactly one open file, a missing target means that file.
  if (target===undefined || target===null || target==='') return files.size===1 ? files.values().next().value : undefined;
  if (files.has(target)) return files.get(target);
  if (typeof target!=='string') return;
  let field,value;
  if (target.startsWith('name:')) {
    value=target.slice(5);
    const exact=[...files.values()].filter(f=>f.name===value && value);
    if (exact.length>1) fail(409,'Several open files are named '+JSON.stringify(value)+'. Use a connection ID: '+listing());
    if (exact.length) return exact[0];
    const loose=[...files.values()].filter(f=>value && f.name.toLowerCase().includes(value.toLowerCase()));
    if (loose.length>1) fail(409,'Several open files match '+JSON.stringify(value)+': '+loose.map(f=>f.name+' ('+f.id.slice(0,8)+')').join(', '));
    return loose[0];
  }
  if (target.startsWith('key:')) {field='fileKey';value=target.slice(4);}
  else if (/^#?[0-9a-f-]{6,36}$/i.test(target)) {
    const prefix=target.replace(/^#/,'').toLowerCase();
    const live=[...files.values()].filter(f=>f.id.startsWith(prefix));
    if (live.length>1) fail(409,'Ambiguous short ID. Use more characters: '+listing());
    if (live.length) return live[0];
    const old=retired.get(target);
    if (!old) return;
    field='fileKey';value=old.fileKey;
  } else {
    let url;
    try {url=new URL(target);} catch {return;}
    if (url.protocol!=='https:' || !['www.figma.com','figma.com'].includes(url.hostname)) return;
    const m=url.pathname.match(/^\/(?:file|design|slides|deck|proto|board)\/([A-Za-z0-9]+)(?:\/branch\/([A-Za-z0-9]+))?(?:\/|$)/);
    if (!m) return;
    field='fileKey';value=m[2] || m[1];
  }
  const matches=[...files.values()].filter(f=>f[field]===value && value);
  if (matches.length>1) fail(409,'Ambiguous target. Copy the connection ID from the intended file.');
  return matches[0];
}
function missingFile(target) {
  if (!files.size) return 'No Figma file is connected. Open pitch.dog bridge in the file and leave the panel open.';
  if (target===undefined || target===null || target==='') return 'Several files are open. Choose one: '+listing();
  return 'File is disconnected or the target did not match. Open files: '+listing();
}
function verifyFile(file) {
  if (file.paused || file.job?.r.state==='running' && file.job.restored) return Promise.reject(new Error('File is paused or recovering an edit'));
  if (file.checking) return file.checking;
  const start=performance.now();
  file.checking=agent('/run',{file:file.id,actor:'Connection check',commands:[{op:'read',id:'$page',childCount:false}]}).then(reply=>{
    const page=reply.results?.[0];
    if (!reply.ok || page?.type!=='PAGE') fail(502,'The editor could not confirm its current page.');
    file.lastCheck={at:Date.now(),ms:Math.max(1,Math.round(performance.now()-start)),page:page.name};
    return file.lastCheck;
  }).finally(()=>{file.checking=null;});
  return file.checking;
}
function setPause(file,paused) {
  if (file.paused!==paused) file.pauseRevision=(file.pauseRevision || 0)+1;
  file.paused=paused;
  trackSession(file);
  wake(file,{paused});
}
function wake(file,value) {
  if (!file.poll) return;
  const poll=file.poll;file.poll=null;clearTimeout(poll.timer);send(poll.res,200,{...value,paused:file.paused,pauseRevision:file.pauseRevision || 0});
}
function dispatch(file) {
  if (file.paused || file.job || !file.poll || !file.queue.length) return;
  const job=file.queue[0], r=job.r;
  if (Date.now()>=r.deadline) return finishJob(file,job,'expired',504,{error:'Expired before dispatch.'});
  file.queue.shift();file.job=job;
  const needsAck=file.protocol>=3 && !r.transient;
  if (needsAck) {
    r.state='offered';r.offer=randomUUID();job.offers=(job.offers||0)+1;writeRecord(r);
    clearTimeout(job.timer);
    job.timer=setTimeout(()=>releaseOffer(file,job),Math.min(3000,Math.max(1,r.deadline-Date.now())));
  } else startJob(file,job);
  wake(file,{job:{id:r.id,actor:r.actor,label:r.label,started:r.started || Date.now(),deadline:r.deadline,assets:r.assets,media:r.media || [],commands:job.commands,offer:r.offer,needsAck}});
}
function startJob(file,job) {
  Object.assign(job.r,{state:'running',started:Date.now(),deadline:Date.now()+job.r.timeout});
  writeRecord(job.r);arm(file,job);
}
function releaseOffer(file,job) {
  if (file.job!==job || job.r.state!=='offered') return;
  if (job.offers>=3 || Date.now()>=job.r.deadline) return finishJob(file,job,'expired',504,{error:'No panel acknowledged this job. No commands ran.'});
  file.job=null;job.r.state='queued';writeRecord(job.r);file.queue.unshift(job);arm(file,job);dispatch(file);
}
function finishJob(file,job,state,status,value) {
  complete(job.r,state,status,value);
  clearTimeout(job.timer);
  if (file.job===job) file.job=null;
  else file.queue=file.queue.filter(j=>j!==job);
  for (const res of job.waiters) send(res,status,value);
  dispatch(file);
}
function arm(file,job) {
  clearTimeout(job.timer);
  job.timer=setTimeout(()=>{
    if (file.job===job) return drop(file,'Run deadline passed after dispatch. Inspect the canvas before retrying.');
    finishJob(file,job,'expired',504,{error:'Expired in the queue before dispatch.'});
  },Math.max(1,job.r.deadline-Date.now()));
}
function drop(file,reason='File disconnected after dispatch. Inspect the canvas before retrying.') {
  file.paused=true;wake(file,{});
  for (const job of file.queue.slice()) finishJob(file,job,'cancelled',410,{error:'File disconnected before dispatch.'});
  if (file.job) {const ran=file.job.r.state==='running';finishJob(file,file.job,ran?'unknown':'cancelled',410,{error:ran?reason:'Closed before acknowledgement. No commands ran.'});}
  files.delete(file.id);remove('sessions',file.id);retire(file);
}
function cancelJob(r) {
  if (r.state==='cancelled') return;
  if (!['queued','offered'].includes(r.state)) fail(409,'This job was already dispatched or finished. Only queued work can be cancelled.');
  const f=files.get(r.file),job=[f.job,...f.queue].find(j=>j?.r===r);
  finishJob(f,job,'cancelled',409,{error:'Cancelled before dispatch.'});
}
function expire() {
  const now=Date.now();
  for (const r of records.values()) if (terminal(r) && r.until<=now) forgetRecord(r);
  trimOutputs(records);trimProofs();pruneHistory();
  for (const f of files.values()) if (!f.job && now-f.seen>32000) drop(f);
}
for (const f of restore('sessions')) files.set(f.id,{...f,queue:[],poll:null,job:null,checkpoint:f.seen});
for (const r of restore('receipts')) {
  if (terminal(r) && r.until<=Date.now()) {remove('receipts',r.id);continue;}
  records.set(r.id,r);recent.set(recordKey(r.file,r.requestId),r);
  if (terminal(r)) {if (!archive.has(r.id)) archiveJob(r);continue;}
  const f=files.get(r.file);
  if (['queued','offered'].includes(r.state)) complete(r,'cancelled',409,{error:'Helper restarted before dispatch. Submit a new job to run it.'});
  else if (!f || r.deadline<=Date.now()) complete(r,'unknown',409,{error:'Completion is unknown. Inspect the canvas before retrying.'});
  else {
    f.job={r,restored:true,waiters:new Set()};arm(f,f.job);
  }
}
expire();
setInterval(expire,5000).unref();
const pluginHandler = handler(async (req, res) => {
  if (!['127.0.0.1:' + port,'localhost:' + port].includes(req.headers.host)) fail(403,'Unexpected host');
  const origin = req.headers.origin;
  if (origin !== undefined && !['null','https://www.figma.com','https://figma.com','https://figma.com:443','https://www.figma.com:443'].includes(origin)) fail(403,'Unexpected origin');
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary','Origin');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Private-Network':'true','Access-Control-Max-Age':'300'});
    return res.end();
  }
  const font = req.method === 'GET' && /^\/fonts\/(pd-body-roman|pd-eyebrow-site)\.woff2$/.exec(req.url);
  if (font) return sendFont(res, font[1]);
  const data = await body(req);
  if (req.url === '/request-pair') {
    if (typeof data.nonce!=='string' || !/^[0-9a-f]{64}$/.test(data.nonce) || !['figma','slides','figjam'].includes(data.editor)) fail(400,'Invalid pairing request');
    const id=digest(data.nonce).toString('hex').slice(0,24);
    openRequests();
    let entry=requests.get(id);
    if (!entry) {
      if (requests.size>=12) fail(429,'Too many pairing requests');
      // The server picks the code, so a requester cannot grind for one that matches the real panel.
      const code=Array.from({length:6},()=>approvalAlphabet[randomInt(approvalAlphabet.length)]).join('');
      entry={id,code,editor:data.editor,name:String(data.name || '').slice(0,200),approved:false};
      requests.set(id,entry);
    }
    entry.seen=Date.now();
    if (entry.approved) {requests.delete(id);return send(res,200,{key});}
    return send(res,200,{waiting:true,code:entry.code.slice(0,3)+'-'+entry.code.slice(3)});
  }
  if (req.url === '/pair') {
    if (!pairing || pairing.until < Date.now() || pairing.attempts <= 0) fail(403, 'Generate a fresh pairing code on this Mac.');
    pairing.attempts--;
    if (!equal(data.code, pairing.code)) fail(403,'Incorrect pairing code');
    pairing = null;
    return send(res,200,{key});
  }
  if (!equal(req.headers.authorization, 'Bearer ' + key)) fail(401, 'Pair this Figma installation.');
  if (req.url === '/connect') {
    if (!['slides','figma','figjam'].includes(data.editor) || typeof data.name !== 'string') fail(400,'Missing editor or file name');
    expire();
    for (const f of [...files.values()]) {
      if (!data.fileKey || f.fileKey!==data.fileKey) continue;
      // A panel that closed without saying goodbye has no open poll. Let its reopened panel take over at once.
      if (!f.poll && !f.job && Date.now()-f.seen>5000) drop(f,'Replaced by a reopened panel.');
      else fail(409,'This file already has a connected panel. Use the existing target.');
    }
    if (files.size >= capacity) fail(409,'Connection limit reached. Close a bridge panel to free one.');
    const file = {id:randomUUID(), secret:randomBytes(24).toString('hex'), name:data.name.slice(0,200), editor:data.editor, page:String(data.page || '').slice(0,200), seen:Date.now(), job:null, poll:null, queue:[]};
    file.fileKey=typeof data.fileKey==='string'?data.fileKey.slice(0,160):null;
    file.version=typeof data.version==='string'?data.version.slice(0,32):null;
    file.protocol=[2,3,4].includes(data.protocol)?data.protocol:1;file.paused=false;file.selection=readSelection(data.selection);trackSession(file);files.set(file.id,file);
    if (files.size===5) for (const other of files.values()) wake(other,{paused:other.paused});
    return send(res,200,{id:file.id, secret:file.secret});
  }
  const file = files.get(data.id);
  if (!file || !equal(file.secret, data.secret)) fail(410,'File connection expired');
  file.seen = Date.now();
  if (Date.now()-file.checkpoint>10000) trackSession(file);
  if (req.url==='/ack') {
    const job=file.job;
    if (!job || job.r.id!==data.jobId || job.r.offer!==data.offer || !['offered','running'].includes(job.r.state)) return send(res,200,{go:false});
    if (job.r.state==='offered') {
      if (file.paused) {releaseOffer(file,job);return send(res,200,{go:false});}
      startJob(file,job);
    }
    return send(res,200,{go:true,started:job.r.started,deadline:job.r.deadline});
  }
  if (req.url==='/activity') {
    const live=[file.job,...file.queue].filter(Boolean).map(j=>jobInfo(j.r));
    const past=historyPage(file,data);
    return send(res,200,{...past,jobs:[...(past.offset?[]:live),...past.jobs]});
  }
  if (req.url==='/cancel') {
    const r=file.queue.find(j=>j.r.id===data.jobId)?.r || records.get(data.jobId);
    if (!r || r.file!==file.id) fail(404,'Unknown job in this file');
    cancelJob(r);return send(res,200,jobInfo(r));
  }
  if (req.url==='/state') {
    const selection=readSelection(data.selection);if (selection) file.selection=selection;
    if (typeof data.page === 'string') file.page = data.page.slice(0,200);
    if (typeof data.paused==='boolean') setPause(file,data.paused);
    return send(res,200,info(file));
  }
  if (req.url==='/media') {
    if (!file.job || file.job.r.id!==data.jobId || !(file.job.r.media || []).includes(data.sha)) fail(403,'Media is outside this job');
    const path=mediaPath(data.sha);
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':fs.statSync(path).size,'Cache-Control':'no-store'});
    return new Promise((resolve,reject)=>fs.createReadStream(path).on('error',reject).on('end',resolve).pipe(res));
  }
  if (req.url==='/asset') {
    if (!file.job || file.job.r.id!==data.jobId || !file.job.r.assets.includes(data.sha)) fail(403,'Asset is outside this job');
    return send(res,200,{base64:readAsset(data.sha)});
  }
  if (req.url === '/check') return send(res,200,await verifyFile(file));
  if (req.url === '/poll') {
    if (typeof data.page === 'string') file.page = data.page.slice(0,200);
    const selection=readSelection(data.selection);if (selection) file.selection=selection;
    if (typeof data.name === 'string' && data.name!==file.name) {file.name=data.name.slice(0,200);trackSession(file);}
    wake(file,{paused:file.paused});
    // State can change during the 350 ms gap between polls. An old cursor
    // gets an immediate reply even if the next long poll would sit idle.
    const pauseRevision=file.pauseRevision || 0;
    if (Number.isSafeInteger(data.pauseRevision) && data.pauseRevision!==pauseRevision)
      return send(res,200,{paused:file.paused,pauseRevision});
    // Share Chromium's small HTTP/1 socket pool. Leave room for new connections,
    // ACKs and uploads, even with 32 idle panels on the same origin.
    const held=Array.from(files.values()).filter(f=>f.poll).length;
    if (held>=4 && !file.job && !file.queue.length && atLeast(file.version,'7.0.0'))
      return send(res,200,{paused:file.paused,pauseRevision,retryMs:350});
    const poll = {res, timer:setTimeout(() => wake(file,{paused:file.paused}), files.size>4 && !file.job?450:10000)};
    file.poll = poll;
    res.once('close', () => {
      clearTimeout(poll.timer);
      if (file.poll === poll) file.poll = null;
    });
    return dispatch(file);
  }
  if (req.url==='/proof') {
    const job=file.job;
    if (!job || job.r.id!==data.jobId || job.r.state!=='running' || file.editor!=='slides') fail(403,'No active Slides batch');
    const index=job.proofs?.length || 0;
    if (index>=500 || typeof data.slideId!=='string' || !data.slideId || data.slideId.length>160) fail(400,'Invalid proof target');
    const path=saveProof(job.r.id,index,data.base64);
    (job.proofs??=[]).push({id:data.slideId,name:String(data.name||'').slice(0,200),path});
    return send(res,200,{saved:true});
  }
  if (req.url === '/result') {
    const r=records.get(data.jobId);
    if (r && r.file===file.id && ['finished','failed'].includes(r.state)) return send(res,200,{received:true});
    if (!file.job || file.job.r.state!=='running' || file.job.r.id!==data.jobId) fail(409,'Job is no longer running');
    if (typeof data.result?.ok!=='boolean') fail(400,'Invalid result');
    if (file.job.proofs) data.result.proofs=file.job.proofs;
    finishJob(file,file.job,data.result.ok?'finished':'failed',200,data.result);
    return send(res,200,{received:true});
  }
  if (req.url === '/disconnect') { drop(file); return send(res,200,{}); }
  fail(404,'Unknown plugin route');
});
const plugin = http.createServer(pluginHandler);

const control = http.createServer(handler(async (req,res) => {
  if (req.url==='/media') {
    // Raw bytes, not JSON: video is up to 100 MiB. An empty body only asks whether the helper has it.
    if (req.method!=='POST') fail(405,'POST required');
    const sha=req.headers['x-media-sha256'];
    if (typeof sha!=='string' || !/^[a-f0-9]{64}$/.test(sha)) fail(400,'Send x-media-sha256');
    if (req.headers['content-length']==='0') {req.resume();return send(res,200,{sha,present:hasMedia(sha),size:mediaInfo(sha)?.size});}
    const pinned=new Set();
    for (const r of records.values()) if (!terminal(r)) for (const id of r.media || []) pinned.add(id);
    try {return send(res,200,await putMedia(req,sha,pinned));}
    // A rejected upload may still be streaming. Close the connection so its bytes never reach the next request.
    catch(error) {res.setHeader('Connection','close');fail(/exceeds/.test(error.message)?413:400,error.message);}
  }
  const data = await body(req);
  if (req.url==='/resolve') {
    const file=resolveFile(data.file);
    if (!file) fail(404,missingFile(data.file));
    return send(res,200,{id:file.id});
  }
  if (req.url==='/doctor') {
    const result=await Promise.all([...files.values()].map(async f=>{
      const snapshot=info(f);
      let state=f.protocol<2?'outdated':f.paused?'paused':f.job || f.queue.length?'busy':'idle';
      if (state==='busy' && Date.now()-f.seen>65000) state='unverified';
      if (state==='idle') {
        let timer;
        try {
          await Promise.race([verifyFile(f),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Probe timed out')),2000);})]);
          state='verified';
        } catch {state='unverified';}
        finally {clearTimeout(timer);}
      }
      return {...snapshot,health:state,lastCheck:f.lastCheck || null};
    }));
    return send(res,200,{version,capacity,files:result});
  }
  if (req.url === '/pending') return send(res,200,{requests:openRequests().map(({id,name,editor,seen})=>({id,name,editor,seen}))});
  if (req.url === '/approve') {
    openRequests();
    const code=String(data.id || data.code || '').toUpperCase().replace(/[^0-9A-Z]/g,'');
    const entry=requests.get(data.id) || [...requests.values()].find(r=>r.code===code);
    if (!entry) fail(404,'No waiting panel shows that code. Copy the code from the Figma panel.');
    entry.approved=true;
    return send(res,200,{approved:true});
  }
  if (req.url === '/files') {
    const connected=[...files.values()];
    if (data.verify!==true) return send(res,200,{capacity,files:connected.map(info)});
    const checked=await Promise.all(connected.map(async file=>{
      try {await verifyFile(file);return {...info(file),verified:true};}
      catch(error) {return {...info(file),verified:false,error:error.message};}
    }));
    return send(res,200,{capacity,files:checked});
  }
  if (req.url === '/pair') {
    pairing = {code:String(randomInt(10000000,100000000)), until:Date.now()+300000, attempts:5};
    return send(res,200,{code:pairing.code, validForSeconds:300});
  }
  if (req.url==='/asset') {
    const pinned=new Set();
    for (const r of records.values()) if (!terminal(r)) for (const id of r.assets) pinned.add(id);
    return send(res,200,putAsset(data.sha,data.base64,pinned));
  }
  if (req.url==='/history') {
    const f=data.file?resolveFile(data.file) || {id:data.file,fileKey:String(data.file).startsWith('key:')?data.file.slice(4):null}:null;
    return send(res,200,historyPage(f,data));
  }
  if (req.url==='/jobs') {
    const filter=data.file?resolveFile(data.file)?.id || data.file:null;
    const list=[...records.values()].filter(r=>(!filter || r.file===filter) && r.actor!=='Connection check');
    return send(res,200,{jobs:list.sort((a,b)=>b.queuedAt-a.queuedAt).slice(0,100).map(jobInfo)});
  }
  if (req.url==='/job' || req.url==='/cancel') {
    const r=data.id?records.get(data.id):recent.get(recordKey(resolveFile(data.file)?.id || data.file,data.requestId));
    if (!r) fail(404,'No retained job with that ID');
    if (req.url==='/cancel') cancelJob(r);
    return send(res,200,{...jobInfo(r),status:r.status,result:resultOf(r)});
  }
  if (req.url==='/pause') {
    const f=resolveFile(data.file);if (!f) fail(404,'Unknown file');
    if (typeof data.paused!=='boolean') fail(400,'Supply paused');
    setPause(f,data.paused);return send(res,200,info(f));
  }
  if (req.url !== '/run') fail(404,'Unknown agent route');
  if (!Array.isArray(data.commands) || !data.commands.length || data.commands.length>100) fail(400,'Send 1–100 commands per request');
  const requestId=data.requestId===undefined?randomUUID():data.requestId;
  if (typeof requestId!=='string' || !/^[A-Za-z0-9._-]{1,96}$/.test(requestId)) fail(400,'Invalid requestId');
  const file=resolveFile(data.file);
  const identity=file?.id || data.file;
  const signature=digest(JSON.stringify(data.commands)).toString('hex');
  // A retry can name the file by an older connection ID. Its receipt lives under the ID used at the time.
  const saved=recent.get(recordKey(identity,requestId)) || recent.get(recordKey(data.file,requestId));
  if (saved) {
    if (saved.signature!==signature) fail(409,'This requestId already identifies a different batch');
    const owner=files.get(saved.file);
    if (data.detach) {
      if (!terminal(saved)) [owner.job,...owner.queue].find(j=>j?.r===saved).detached=true;
      return send(res,200,jobInfo(saved));
    }
    if (terminal(saved)) return send(res,saved.status,resultOf(saved));
    const job=[owner.job,...owner.queue].find(j=>j?.r===saved);
    addWaiter(owner,job,res);
    return;
  }
  if (!file) fail(404,missingFile(data.file));
  if (!atLeast(file.version,'4.0.0') && data.commands.some(c=>c?.op==='revert' && c.ids!==undefined))
    fail(409,'Reopen the updated plugin before reverting individual layers.');
  if (file.queue.length>=16) fail(429,'File queue is full. Wait for existing requests.');
  const transient=!data.requestId && !data.detach && data.commands.every(c=>readOps.has(c?.op));
  if (!transient && records.size>=2048) fail(429,'Receipt capacity reached. Wait for a receipt to expire.');
  if (!atLeast(file.version,'7.1.0') && data.commands.some(c=>['posterStatus','switchPosters','revealGuide','selectReveal'].includes(c?.op)))
    fail(409,'Reopen pitch.dog bridge in this file to use deck tools (v7.1).');
  const media=jobMedia(data.commands);
  if (!atLeast(file.version,'7.0.0') && (media.length>6 || data.commands.some(c=>['locate','build','version','fileLink'].includes(c?.op) || c?.poster!==undefined || c?.showPoster!==undefined || c?.source?.format==='webp')))
    fail(409,'Close and reopen pitch.dog bridge in this file to use v7 features.');
  if (data.commands.some(c=>c?.op==='media') && !atLeast(file.version,'6.0.0')) fail(409,'Reopen the updated Figma plugin (v6) to place video and GIFs.');
  const timeout=data.timeoutMs??(data.commands.some(c=>c?.op==='script')?600000:media.length || data.commands.some(c=>c?.op==='switchPosters')?300000:60000);
  if (!Number.isInteger(timeout) || timeout<1000 || timeout>3600000) fail(400,'timeoutMs must be 1,000–3,600,000');
  const actor=String(data.actor || 'Local agent').replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,80) || 'Local agent';
  const assets=jobAssets(data.commands);
  if (assets.length && file.protocol<2) fail(409,'Reopen the updated Figma plugin to use assets and scripts.');
  const label=String(data.label || [...new Set(data.commands.map(c=>c?.op || 'command'))].slice(0,3).join(', ')+' · '+data.commands.length+' command'+(data.commands.length===1?'':'s')).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,120);
  const r={id:randomUUID(),requestId,file:file.id,fileKey:file.fileKey,fileName:file.name,state:'queued',actor,label,signature,assets,media,
    queuedAt:Date.now(),deadline:Date.now()+60000,timeout,transient};
  writeRecord(r);
  const job={r,commands:data.commands,waiters:new Set(),detached:data.detach===true};
  file.queue.push(job);arm(file,job);
  if (data.detach) send(res,200,jobInfo(r));
  else addWaiter(file,job,res);
  dispatch(file);
}));

// Bind TCP first. A second process must never unlink the active agent socket.
plugin.listen(port,'127.0.0.1', () => {
  if (fs.existsSync(socketPath)) {
    if (!fs.lstatSync(socketPath).isSocket()) throw new Error('Expected a Unix socket at ' + socketPath);
    fs.unlinkSync(socketPath);
  }
  control.listen(socketPath, () => fs.chmodSync(socketPath,0o600));
  const v6 = http.createServer(pluginHandler);
  v6.on('error', err => console.error('IPv6 loopback unavailable:', err.code));
  v6.listen({host:'::1',port,ipv6Only:true});
});
