import { homedir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';

export const stateDir = process.env.PITCHDOG_STATE || join(homedir(), 'Library', 'Application Support', 'pitch.dog bridge', 'state');
export const socketPath = join(stateDir, 'agent.sock');
export const port = Number(process.env.PITCHDOG_PORT || 47831);
export const maxBytes = 12 * 1024 * 1024;
export const version = '7.1.0';
// Feature gates compare versions. An exact match would lock newer panels out of older features.
export function atLeast(actual, wanted) {
  const parse = v => String(v || '0').split('.').map(n => parseInt(n, 10) || 0);
  const a = parse(actual), b = parse(wanted);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  return true;
}

// Streams a local file to the helper as raw bytes. With size 0 it only asks whether the helper has it.
export function uploadMedia(file, sha, size) {
  return request('/media', null, {headers:{'Content-Type':'application/octet-stream','Content-Length':size,'x-media-sha256':sha}, file:size?file:null});
}
function request(path, data = {}, raw) {
  return new Promise((resolve, reject) => {
    const req = http.request({socketPath, path, method: 'POST', headers: raw?.headers || {'Content-Type': 'application/json'}}, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try {
          const value = JSON.parse(raw);
          if (res.statusCode >= 400) throw Object.assign(new Error(value.error || 'Bridge request failed'),{status:res.statusCode});
          resolve(value);
        } catch (error) { reject(error); }
      });
    });
    req.on('error', error => {if (['ENOENT','ECONNREFUSED'].includes(error.code)) error.message='Bridge service is offline. Run Install.command.';reject(error);});
    req.setTimeout(path==='/run'?Math.max(75000,(data.timeoutMs || 60000)+65000):path==='/media'?600000:75000, () => req.destroy(new Error('Bridge request timed out. Inspect the file before retrying an edit.')));
    if (raw?.file) fs.createReadStream(raw.file).on('error',error=>req.destroy(error)).pipe(req);
    else if (raw) req.end();
    else req.end(JSON.stringify(data));
  });
}
export const reads=new Set(['context','read','children','query','slides','fonts','history','inspectPlan','export','audit','catalog','handoff','changes','selectionStatus','view','locate','fileLink','posterStatus']);

// A lost transport can hide a completed edit. Reattach by ID without submitting the commands again.
export async function agent(path,data={}) {
  if (path!=='/run') return request(path,data);
  if (data.timeoutMs===undefined && data.commands?.some(c=>c?.op==='script')) data={...data,timeoutMs:600000};
  else if (data.timeoutMs===undefined && data.commands?.some(c=>c?.op==='media' && c.media || c?.op==='switchPosters')) data={...data,timeoutMs:300000};
  if (typeof data.file==='string' && /^(?:key:|name:|https:\/\/)/.test(data.file)) {
    const target=await request('/resolve',{file:data.file});data={...data,file:target.id};
  }
  if (!data.requestId && !data.detach && data.commands?.every(c=>reads.has(c?.op))) return request(path,data);
  const work={...data,requestId:data.requestId??randomUUID()};
  try {return await request(path,work);}
  catch(error) {
    if (!['EPIPE','ECONNRESET','ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) throw error;
    const until=Date.now()+(data.timeoutMs??60000)+60000;
    let delay=50;
    while (Date.now()<until) {
      try {
        const job=await request('/job',{file:data.file,requestId:work.requestId});
        if (work.detach) return job;
        if (job.status!==undefined) {
          if (job.status>=400) throw Object.assign(new Error(job.result?.error || job.state),{status:job.status});
          return job.result;
        }
      } catch(failure) {
        if (failure.status===404) throw Error('No receipt for '+work.requestId+'. Inspect the file before retrying.');
        if (failure.status) throw failure;
      }
      await new Promise(done=>setTimeout(done,delay));delay=Math.min(1000,delay*2);
    }
    throw Error('Still waiting on '+work.requestId+'. Inspect pitchdog jobs before retrying.');
  }
}
