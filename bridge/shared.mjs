import { homedir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';

export const stateDir = process.env.PITCHDOG_STATE || join(homedir(), 'Library', 'Application Support', 'pitch.dog bridge', 'state');
export const socketPath = join(stateDir, 'agent.sock');
export const port = Number(process.env.PITCHDOG_PORT || 47831);
export const maxBytes = 12 * 1024 * 1024;

export function agent(path, data = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({socketPath, path, method: 'POST', headers: {'Content-Type': 'application/json'}}, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { raw += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try {
          const value = JSON.parse(raw);
          if (res.statusCode >= 400) throw new Error(value.error || 'Bridge request failed');
          resolve(value);
        } catch (error) { reject(error); }
      });
    });
    req.on('error', error => reject(new Error(['ENOENT','ECONNREFUSED'].includes(error.code) ? 'Bridge service is offline. Run Install.command.' : error.message)));
    req.setTimeout(75000, () => req.destroy(new Error('Bridge request timed out. Inspect the file before retrying an edit.')));
    req.end(JSON.stringify(data));
  });
}
