import http from 'node:http';
import fs from 'node:fs';
import { join } from 'node:path';
import { randomBytes, randomInt, randomUUID, timingSafeEqual, createHash } from 'node:crypto';
import { stateDir, socketPath, port, maxBytes, agent } from './shared.mjs';

process.umask(0o077);
fs.mkdirSync(stateDir, {recursive: true, mode: 0o700});
const keyFile = join(stateDir, 'device-key');
if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, randomBytes(32).toString('hex'), {flag:'wx', mode:0o600});
const key = fs.readFileSync(keyFile, 'utf8').trim();
const files = new Map();
let pairing;
const requests = new Map();
function openRequests() {
  for (const [id,r] of requests) if (Date.now()-r.seen>20000) requests.delete(id);
  return [...requests.values()];
}
const recent = new Map();
let cacheSize = 0;
const cacheBudget = 24 * 1024 * 1024;
function forget(id) {
  const item = recent.get(id);
  if (item) cacheSize -= item.bytes;
  recent.delete(id);
}
function remember(job, status, value) {
  if (!job.cacheId) return;
  const bytes = Buffer.byteLength(JSON.stringify(value));
  // Keep compact receipts for large exports.
  if (bytes > 1024 * 1024) {
    value = {error:'Request finished; its large response was not cached. Inspect the file before issuing another edit.'};
    status = 409;
  }
  const item = {signature:job.signature, status, value, bytes:Math.min(bytes,1024*1024), until:Date.now()+300000};
  recent.set(job.cacheId,item);
  cacheSize += item.bytes;
  while (recent.size>256 || cacheSize>cacheBudget) forget(recent.keys().next().value);
}
const digest = value => createHash('sha256').update(String(value)).digest();
const equal = (a, b) => timingSafeEqual(digest(a), digest(b));
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function send(res, status, value) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
  res.end(JSON.stringify(value));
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
function info(file) {
  return {id:file.id, name:file.name, editor:file.editor, page:file.page, busy:!!file.job, queued:file.queue.length, lastCheck:file.lastCheck || null};
}
function verifyFile(file) {
  if (file.checking) return file.checking;
  const start=performance.now();
  // Concurrent observers can share the same read-only probe.
  file.checking=agent('/run',{file:file.id,commands:[{op:'read',id:'$page',childCount:false}]}).then(reply=>{
    const page=reply.results?.[0];
    if (!reply.ok || page?.type!=='PAGE') fail(502,'The editor could not confirm its current page.');
    file.lastCheck={at:Date.now(),ms:Math.max(1,Math.round(performance.now()-start)),page:page.name};
    return file.lastCheck;
  }).finally(()=>{file.checking=null;});
  return file.checking;
}
function wake(file, value) {
  if (!file.poll) return;
  const poll = file.poll;
  file.poll = null;
  clearTimeout(poll.timer);
  send(poll.res, 200, value);
}
function dispatch(file) {
  const job = file.job;
  if (!file.poll || !job || job.sent) return;
  job.sent = true;
  wake(file, {job:{id:job.id, commands:job.commands}});
}
function settle(file, status, value, advance = true) {
  const job = file.job;
  if (!job) return;
  clearTimeout(job.timer);
  file.job = null;
  remember(job, status, value);
  send(job.res, status, value);
  if (advance) next(file);
}
function drop(file) {
  wake(file, {});
  for (const job of file.queue.splice(0)) { clearTimeout(job.timer); send(job.res,410,{error:'File disconnected before dispatch.'}); }
  settle(file, 410, {error:file.job?.sent ? 'File disconnected after dispatch. Inspect it before retrying.' : 'File disconnected before dispatch.'});
  files.delete(file.id);
}
function expire() {
  for (const [id,item] of recent) if (item.until <= Date.now()) forget(id);
  for (const file of files.values()) {
    if (Date.now() - file.seen > (file.job?.sent ? 70000 : 32000)) drop(file);
  }
}
setInterval(expire, 5000).unref();

const pluginHandler = handler(async (req, res) => {
  if (!['127.0.0.1:' + port,'localhost:' + port].includes(req.headers.host)) fail(403,'Unexpected host');
  const origin = req.headers.origin;
  if (origin !== undefined && !['null','https://www.figma.com','https://figma.com','https://figma.com:443','https://www.figma.com:443'].includes(origin)) fail(403,'Unexpected origin');
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary','Origin');
  }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Allow-Private-Network':'true','Access-Control-Max-Age':'300'});
    return res.end();
  }
  const data = await body(req);
  if (req.url === '/request-pair') {
    if (typeof data.nonce!=='string' || !/^[0-9a-f]{64}$/.test(data.nonce) || !['figma','slides'].includes(data.editor)) fail(400,'Invalid pairing request');
    const id=digest(data.nonce).toString('hex').slice(0,24);
    openRequests();
    let entry=requests.get(id);
    if (!entry) {
      if (requests.size>=12) fail(429,'Too many pairing requests');
      entry={id,editor:data.editor,name:String(data.name || '').slice(0,200),approved:false};
      requests.set(id,entry);
    }
    entry.seen=Date.now();
    if (entry.approved) {requests.delete(id);return send(res,200,{key});}
    return send(res,200,{waiting:true});
  }
  if (req.url === '/pair') {
    if (!pairing || pairing.until < Date.now() || pairing.attempts <= 0) fail(403, 'Generate a fresh pairing code on this Mac.');
    pairing.attempts--;
    if (!equal(data.code, pairing.code)) fail(403,'Incorrect pairing code');
    pairing = null;
    return send(res,200,{key});
  }
  if (!equal(req.headers.authorization, 'Bearer ' + key)) fail(401, 'Pair this Figma installation.');
  expire();
  if (req.url === '/connect') {
    if (!['slides','figma'].includes(data.editor) || typeof data.name !== 'string') fail(400,'Missing editor or file name');
    if (files.size >= 4) fail(409,'All four connections are in use. Close a bridge panel to free one.');
    const file = {id:randomUUID(), secret:randomBytes(24).toString('hex'), name:data.name.slice(0,200), editor:data.editor, page:String(data.page || '').slice(0,200), seen:Date.now(), job:null, poll:null, queue:[]};
    files.set(file.id,file);
    return send(res,200,{id:file.id, secret:file.secret});
  }
  const file = files.get(data.id);
  if (!file || !equal(file.secret, data.secret)) fail(410,'File connection expired');
  file.seen = Date.now();
  if (req.url === '/check') return send(res,200,await verifyFile(file));
  if (req.url === '/poll') {
    if (typeof data.page === 'string') file.page = data.page.slice(0,200);
    if (typeof data.name === 'string') file.name = data.name.slice(0,200);
    wake(file,{});
    const poll = {res, timer:setTimeout(() => wake(file,{}), 10000)};
    file.poll = poll;
    res.once('close', () => {
      clearTimeout(poll.timer);
      if (file.poll === poll) file.poll = null;
    });
    return dispatch(file);
  }
  if (req.url === '/result') {
    if (!file.job || file.job.id !== data.jobId || !file.job.sent) fail(409,'Job is no longer pending');
    if (typeof data.result?.ok !== 'boolean') fail(400,'Invalid result');
    settle(file,200,data.result);
    return send(res,200,{received:true});
  }
  if (req.url === '/disconnect') { drop(file); return send(res,200,{}); }
  fail(404,'Unknown plugin route');
});
const plugin = http.createServer(pluginHandler);

const control = http.createServer(handler(async (req,res) => {
  const data = await body(req);
  expire();
  if (req.url === '/pending') return send(res,200,{requests:openRequests().map(({id,name,editor})=>({id,name,editor}))});
  if (req.url === '/approve') {
    openRequests();
    const entry=requests.get(data.id);
    if (!entry) fail(404,'Pairing request expired');
    entry.approved=true;
    return send(res,200,{approved:true});
  }
  if (req.url === '/files') {
    const connected=[...files.values()];
    if (data.verify!==true) return send(res,200,{capacity:4,files:connected.map(info)});
    const checked=await Promise.all(connected.map(async file=>{
      try {await verifyFile(file);return {...info(file),verified:true};}
      catch(error) {return {...info(file),verified:false,error:error.message};}
    }));
    return send(res,200,{capacity:4,files:checked});
  }
  if (req.url === '/pair') {
    pairing = {code:String(randomInt(10000000,100000000)), until:Date.now()+300000, attempts:5};
    return send(res,200,{code:pairing.code, validForSeconds:300});
  }
  if (req.url !== '/run') fail(404,'Unknown agent route');

  if (!Array.isArray(data.commands) || data.commands.length < 1 || data.commands.length > 100) fail(400,'Send 1–100 commands per request');
  let cacheId, signature;
  if (data.requestId !== undefined) {
    if (typeof data.requestId !== 'string' || !/^[A-Za-z0-9._-]{1,96}$/.test(data.requestId)) fail(400,'Invalid requestId');
    cacheId = data.file + '/' + data.requestId;
    signature = digest(JSON.stringify(data.commands)).toString('hex');
    const saved = recent.get(cacheId);
    if (saved) {
      if (signature !== saved.signature) fail(409,'This requestId already identifies a different batch');
      return send(res,saved.status,saved.value);
    }
  }
  const file = files.get(data.file);
  if (!file) fail(404,'Choose a currently connected file ID from files.');
  if (cacheId && [file.job,...file.queue].some(job=>job && job.cacheId===cacheId)) fail(409,'Request with this ID is already in progress.');
  if (file.queue.length >= 16) fail(429,'File queue is full. Wait for the current requests.');
  const job = {id:randomUUID(), res, commands:data.commands, sent:false, cacheId, signature};
  file.queue.push(job);
  job.timer = setTimeout(() => {
    if (file.job === job) {
      if (job.sent) {
        // Do not release queued writes into a file whose last result is unknown.
        return drop(file);
      }
      return settle(file,504,{error:'No commands were dispatched before timeout.'});
    }
    file.queue = file.queue.filter(entry => entry !== job);
    send(res,504,{error:'Timed out in queue before dispatch.'});
  },60000);
  res.on('close', () => {
    if (job.sent) return;
    clearTimeout(job.timer);
    file.queue = file.queue.filter(entry => entry !== job);
    if (file.job === job) settle(file,499,{});
  });
  next(file);
}));
function next(file) {
  if (file.job || !file.queue.length) return;
  file.job = file.queue.shift();
  dispatch(file);
}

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
