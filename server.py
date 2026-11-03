#!/usr/bin/env python3
"""pitch.dog Figma Bridge: the helper. One per Mac, shared by every chat and every Figma file.

  python3 server.py            # start it (figrun.py starts it for you when it isn't running)
  python3 figrun.py --status   # what it's doing

Chats queue a job for a named file with figrun.py. The "pitch.dog Figma Bridge" plugin, open in
that file, takes the job, runs it and posts the result back. Each file has its own queue, so
files run side by side; jobs for one file run one at a time, oldest first. README.md has the rest.

How it stays safe
- It listens on 127.0.0.1 only and answers only a Host of localhost or 127.0.0.1 (no DNS rebinding).
- Chat routes need the token in state/token (X-Bridge-Token) and refuse anything a web page sends.
- Plugin routes need the plugin secret that start-up writes into plugin/ui.html (checked before a
  body is read), and answer only Origin "null" (Figma's plugin window) or no Origin.
- A job goes only to a window whose file matches its target, and never while two open files
  could both be that target. The plugin checks the file again before it runs anything.
- A job runs at most once. The window must acknowledge a job before running it; a job not
  acknowledged in time goes back to the queue, and the late window is told not to run it.
- Nothing runs late. A queued job expires when its file isn't open in time or its chat stops asking.
- The log (state/bridge.log) records who ran what, in which file, and how long it took. It never
  records code, attachments, results or script errors.
"""
import fcntl, hmac, json, os, re, secrets, signal, sys, threading, time, traceback

from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

APP, VERSION = 'pitchdog-figma-bridge', '2.0.0'
HERE = os.path.dirname(os.path.abspath(__file__))

# ---- config: figrun.py reads the same two environment variables ----
PORT = int(os.environ.get('FIGMA_BRIDGE_PORT', 38700))
HOME = os.path.abspath(os.environ.get('FIGMA_BRIDGE_HOME') or HERE)   # holds state/ and plugin/
# ---------------------------------------------------------------------
STATE, PLUGIN, SRC = os.path.join(HOME, 'state'), os.path.join(HOME, 'plugin'), os.path.join(HERE, 'plugin-src')
PLUGIN_ORIGINS = set(os.environ.get('FIGMA_BRIDGE_PLUGIN_ORIGINS', 'null').split(','))

def _secs(name, default): return float(os.environ.get('FIGMA_BRIDGE_' + name, default))
POLL_HOLD = _secs('POLL_HOLD', 20)        # a plugin poll waits this long for a job
ACK_TIMEOUT = _secs('ACK_TIMEOUT', 15)    # a window must acknowledge a job this fast, or it's requeued
BEAT_TIMEOUT = _secs('BEAT_TIMEOUT', 120) # a window running a job beats every 5 s; background tabs slow that to once a minute
WINDOW_TTL = _secs('WINDOW_TTL', 15)      # an idle window polls without pause; one not heard from in this long is closed
CLIENT_TTL = _secs('CLIENT_TTL', 60)      # a queued job expires when its chat stops asking for this long
RESULT_TTL = _secs('RESULT_TTL', 600)     # finished jobs are kept this long for their chat to collect
SETTLE = _secs('SETTLE', 65)              # after a crash, wait out one heartbeat (a minute in a background tab) so windows
                                          # still running a job can say so before their file gets another
MAX_BODY = 96 << 20                       # code plus attachments, or a result with images
MAX_OFFERS = 3                            # a job no window will acknowledge fails after this many tries
TERMINAL = ('done', 'failed', 'cancelled', 'expired')
JOB_ID = re.compile(r'^[0-9a-f]{8,32}$')

TOKEN = SECRET = ''
COND = threading.Condition()
WINDOWS = {}   # session -> window
JOBS = {}      # id -> job
QUEUE = []     # ids of queued jobs, oldest first
STARTED = time.time()
SETTLED_AT = STARTED   # no job is handed out before this
LOG_LOCK = threading.Lock()


def now(): return time.time()

def say(msg):
    try: print(f'figma bridge: {msg}', file=sys.stderr, flush=True)
    except Exception: pass

def dumps(obj):
    """JSON that always encodes, even with half an emoji (a lone surrogate) inside."""
    return json.dumps(obj, ensure_ascii=True)

def log(ev, **kw):
    """One JSON line per event in state/bridge.log, rotated at 2 MB. Never code or results. Never raises."""
    try:
        line = dumps({'t': time.strftime('%Y-%m-%dT%H:%M:%S'), 'ev': ev, **kw})
        path = os.path.join(STATE, 'bridge.log')
        with LOG_LOCK:
            if os.path.exists(path) and os.path.getsize(path) > 2 << 20: os.replace(path, path + '.1')
            with open(path, 'a') as fh: fh.write(line + '\n')
    except Exception as e:
        say(f'could not write the log: {e!r}')


# ---------------- files, windows and matching ----------------

def ident(w): return ('key', w['key']) if w['key'] else ('name', w['name'])

def label(t): return t.get('name') or t.get('key') or '?'

def match(target, w):
    """A window is the target when the keys agree, or, if either has no key, the names agree exactly."""
    if target.get('key') and w['key']: return target['key'] == w['key']
    return bool(target.get('name')) and target['name'] == w['name']

def alive(w, t):
    if w.get('closed'): return False
    return w['polling'] > 0 or bool(w['busy']) or t - w['last'] < WINDOW_TTL

def is_stuck(w): return bool(w['busy']) and bool(JOBS.get(w['busy'], {}).get('stuck'))

def look(target, t):
    """Everything the queue needs to know about a target's open windows, in one place."""
    every = [w for w in WINDOWS.values() if alive(w, t)]
    ws = [w for w in every if match(target, w)]
    keys = {w['key'] for w in ws}
    same_file = [w for w in every if w in ws or (w['key'] and w['key'] in keys)]   # a busy window may show an old name
    amb = None
    if len(ws) > 1 and (None in keys or len(keys) > 1):
        amb = (f'{len(ws)} open files match "{label(target)}" and they may not be the same file. '
               'Rename one, close one, or target the file by key (figrun.py --key URL).')
    return {'ws': ws, 'amb': amb, 'live': [w for w in ws if not w['paused']],
            'busy': any(w['busy'] for w in same_file), 'stuck': [w for w in same_file if is_stuck(w)]}

def open_files(t):
    seen, out = set(), []
    for w in WINDOWS.values():
        if alive(w, t) and ident(w) not in seen:
            seen.add(ident(w)); out.append(w['name'] + (' (paused)' if w['paused'] else ''))
    return sorted(out)

def pick(w, t):
    """The oldest queued job this window may run now."""
    if w['paused'] or w['busy'] or w.get('closed') or t < SETTLED_AT: return None
    for jid in QUEUE:
        j = JOBS[jid]
        if not match(j['target'], w): continue
        f = look(j['target'], t)
        if f['amb'] or f['busy']: continue   # ambiguous, or the file is busy in some window: keep its order
        return j
    return None

def offer(j, w, t):
    QUEUE.remove(j['id'])
    j.update(state='offered', session=w['session'], offered=t, offers=j['offers'] + 1)
    w['busy'] = j['id']

def requeue(j, why):
    """Puts an offered job back at the front of the queue; its window, if late, will be told not to run it."""
    w = WINDOWS.get(j['session']) if j['session'] else None
    if w and w['busy'] == j['id']: w['busy'] = None
    if j['offers'] >= MAX_OFFERS:
        return finish(j, 'failed', error=f'the plugin window took this job {j["offers"]} times without starting it; '
                                         'close and reopen the plugin in Figma. Not run.')
    j.update(state='queued', session=None, offered=None, started=None, beat=None)
    QUEUE.insert(0, j['id'])
    log('requeue', id=j['id'], why=why)
    COND.notify_all()

def finish(j, state, out=None, error=None, stuck=False):
    t = now()
    if j['id'] in QUEUE: QUEUE.remove(j['id'])
    j.update(state=state, finished=t, out=out, error=error)
    j['code'] = j['files'] = None   # free the memory; the log never had them
    if stuck: j['stuck'] = True
    w = WINDOWS.get(j['session']) if j['session'] else None
    if w and w['busy'] == j['id'] and not stuck: w['busy'] = None
    if w and state == 'done': w['done'] += 1
    ms = round((t - j['started']) * 1000) if j.get('started') else None
    log(state, id=j['id'], client=j['client'], file=label(j['target']), ms=ms,
        ok=out.get('ok') if isinstance(out, dict) else None, error=(error or '')[:200] or None)
    COND.notify_all()

def public(j, t):
    """What a chat sees of its job."""
    r = {'job': j['id'], 'state': j['state'], 'file': label(j['target'])}
    if j['state'] == 'done':
        out = j['out'] if isinstance(j['out'], dict) else {}
        r['ok'] = out.get('ok') is True
        if r['ok']: r['result'] = out.get('result')
        else: r['error'] = str(out.get('error', 'the plugin sent no error text'))
        r['ms'] = round((j['finished'] - (j['started'] or j['finished'])) * 1000)
    elif j['state'] in TERMINAL:
        r['ok'], r['error'] = False, j['error']
    elif j['state'] == 'queued':
        tg = {'key': j['target'].get('key'), 'name': j['target'].get('name')}
        mine = [x for x in QUEUE if match(JOBS[x]['target'], tg)]
        r['ahead'] = mine.index(j['id']) if j['id'] in mine else 0
        f = look(j['target'], t)
        r['open'], r['paused'] = bool(f['live']), bool(f['ws']) and not f['live']
        r['waited_s'] = round(t - j['created'])
    else:
        r['running_s'] = round(t - (j.get('started') or j['offered'] or t))
    return r

def new_job(jid, target, client, code=None, files=None, timeout=600, wait_open=30, state='queued'):
    t = now()
    return {'id': jid, 'code': code, 'files': files or {}, 'target': target, 'client': client,
            'timeout': timeout, 'wait_open': wait_open, 'state': state, 'created': t, 'client_seen': t,
            'open_by': t + wait_open, 'session': None, 'offered': None, 'offers': 0, 'started': None,
            'beat': None, 'finished': None, 'out': None, 'error': None}


# ---------------- the reaper: every deadline is kept here ----------------

def reap_once(t):
    for j in list(JOBS.values()):
        s = j['state']
        if s == 'queued':
            f = look(j['target'], t)
            if t - j['client_seen'] > CLIENT_TTL:
                finish(j, 'expired', error=f'its chat stopped waiting for {round(t - j["client_seen"])} s. Not run.')
            elif f['amb']:
                finish(j, 'failed', error=f['amb'] + ' Not run.')
            elif f['live'] and not f['stuck']:
                j['open_by'] = t + j['wait_open']   # the file is open and working: keep waiting in line
            elif t > j['open_by']:
                if f['stuck']:
                    why = (f'"{label(j["target"])}" is stuck on job {f["stuck"][0]["busy"]}, which timed out. '
                           'Close and reopen the plugin in that file.')
                elif f['ws']:
                    why = f'"{label(j["target"])}" is paused in Figma (the Pause button in the plugin window).'
                else:
                    why = (f'"{label(j["target"])}" is not open with the bridge. Open files: '
                           f'{", ".join(open_files(t)) or "none"}. In that file: Plugins → Development → '
                           'pitch.dog Figma Bridge.')
                finish(j, 'failed', error=why + ' Not run.')
        elif s == 'offered' and t - j['offered'] > ACK_TIMEOUT:
            requeue(j, 'not acknowledged')
        elif s == 'running':
            if t - j['beat'] > BEAT_TIMEOUT:
                finish(j, 'failed', error=f'the plugin window went quiet for {round(t - j["beat"])} s while running it '
                                          '(closed, or Figma asleep). It may have partly run: check the file before running it again.')
            elif t - j['started'] > j['timeout']:
                finish(j, 'failed', stuck=True,
                       error=f'timed out after {round(j["timeout"])} s and may still be running in Figma. '
                             'Check the file before running it again; split long jobs.')
        elif s in TERMINAL:
            if t - j['finished'] > RESULT_TTL or (j.get('fetched') and t - j['fetched'] > 60):
                w = WINDOWS.get(j['session']) if j['session'] else None
                if not (w and w['busy'] == j['id']):
                    del JOBS[j['id']]
    for sid, w in list(WINDOWS.items()):
        if is_stuck(w) and t - (JOBS[w['busy']]['beat'] or 0) > BEAT_TIMEOUT:
            w['busy'] = None   # a stuck job's window went quiet too
        if not alive(w, t) and not w['gone']:
            w['gone'] = t; log('window_gone', file=w['name'], session=sid[:8]); COND.notify_all()
        if w['gone'] and t - w['gone'] > 600: del WINDOWS[sid]

def reap():
    while True:
        time.sleep(0.25)
        try:
            with COND: reap_once(now())
        except Exception:   # a bad record must never stop every deadline
            say('reaper error, carrying on:\n' + traceback.format_exc())
            log('reaper_error', error=traceback.format_exc(limit=2)[-300:])


# ---------------- HTTP ----------------

class H(BaseHTTPRequestHandler):
    server_version = APP
    timeout = 120
    def log_message(self, *a): pass

    def _send(self, code, obj=None, cors=False):
        body = b'' if obj is None else dumps(obj).encode()
        try:
            self.send_response(code)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            if cors: self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(body); self.wfile.flush()
            return True
        except OSError:
            return False

    def _host_ok(self):
        if (self.headers.get('Host') or '').lower() in (f'localhost:{PORT}', f'127.0.0.1:{PORT}'): return True
        say(f'refused {self.command} {self.path[:40]} for Host {self.headers.get("Host")!r}')
        return False

    def _body(self):
        try: n = int(self.headers.get('Content-Length') or 0)
        except ValueError: return 400, None
        if n < 0 or n > MAX_BODY: self.close_connection = True; return 413, None
        raw = self.rfile.read(n) if n else b''
        try: b = json.loads(raw or b'{}')
        except ValueError: return 400, None
        return (200, b) if isinstance(b, dict) else (400, None)

    def _client_ok(self):
        if self.headers.get('Origin') is not None:   # a web page, never a chat
            say(f'refused {self.command} {self.path[:40]} from origin {self.headers.get("Origin")}'); return False
        return hmac.compare_digest(self.headers.get('X-Bridge-Token', '').encode(), TOKEN.encode())

    def do_OPTIONS(self):
        # The plugin sends only simple requests, so no preflight is needed today. If Figma's browser
        # ever asks first (Private Network Access), the plugin window gets a yes and nothing else does.
        o = self.headers.get('Origin')
        if not self._host_ok() or not urlparse(self.path).path.startswith('/plugin/') or o not in PLUGIN_ORIGINS:
            return self._send(403)
        self.send_response(204)
        for k, v in (('Access-Control-Allow-Origin', '*'), ('Access-Control-Allow-Methods', 'POST'),
                     ('Access-Control-Allow-Headers', 'Content-Type'), ('Access-Control-Allow-Private-Network', 'true'),
                     ('Access-Control-Max-Age', '600'), ('Content-Length', '0')):
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        if not self._host_ok(): return self._send(403)
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path == '/ping':
            return self._send(200, {'app': APP, 'version': VERSION, 'pid': os.getpid(), 'port': PORT})
        if not self._client_ok(): return self._send(403, {'error': 'bad or missing token'})
        if u.path == '/status': return self._send(200, status())
        if u.path == '/result':
            jid = q.get('id', [''])[0]
            try: wait = max(0.0, min(float(q.get('wait', ['0'])[0]), 30.0))
            except ValueError: wait = 0.0
            end = now() + wait
            with COND:
                while True:
                    j = JOBS.get(jid)
                    if not j: return self._send(404, {'error': f'unknown job {jid}'})
                    j['client_seen'] = now()
                    if j['state'] in TERMINAL or now() >= end: break
                    COND.wait(end - now())
                r = public(j, now())
                if j['state'] in TERMINAL: j['fetched'] = now()
            return self._send(200, r)
        self._send(404)

    def do_POST(self):
        if not self._host_ok(): return self._send(403)
        path = urlparse(self.path).path
        if path.startswith('/plugin/'): return self._plugin(path)
        if not self._client_ok(): return self._send(403, {'error': 'bad or missing token'})
        code, b = self._body()
        if b is None: return self._send(code, {'error': 'bad request body'})
        if path == '/enqueue': return self._enqueue(b)
        if path == '/cancel':
            with COND:
                j = JOBS.get(str(b.get('id')))
                if not j: return self._send(404, {'error': 'unknown job'})
                if j['state'] in ('queued', 'offered'):
                    finish(j, 'cancelled', error='cancelled by its chat. Not run.')
                    return self._send(200, {'cancelled': True})
                return self._send(200, {'cancelled': False, 'state': j['state']})
        if path == '/stop':
            with COND:
                active = [j['id'] for j in JOBS.values() if j['state'] not in TERMINAL and not j.get('orphan')]
            if active and not b.get('force'):
                return self._send(409, {'error': f'{len(active)} jobs are queued or running', 'jobs': active})
            self._send(200, {'stopping': True})
            log('stop', forced=bool(active))
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        self._send(404)

    def _enqueue(self, b):
        code, f = b.get('code'), b.get('file')
        if not isinstance(code, str) or not code.strip(): return self._send(400, {'error': 'no code'})
        if not isinstance(f, dict): return self._send(400, {'error': 'no target file'})
        target = {}
        if isinstance(f.get('name'), str) and f['name'].strip(): target['name'] = f['name']   # exact, spaces and all
        if isinstance(f.get('key'), str) and f['key'].strip(): target['key'] = f['key'].strip()
        if not target: return self._send(400, {'error': 'no target file: name the file (figrun.py --file "NAME")'})
        files = b.get('files') or {}
        if not isinstance(files, dict) or not all(isinstance(k, str) and isinstance(v, str) for k, v in files.items()):
            return self._send(400, {'error': 'files must map names to base64 strings'})
        def num(k, d, lo, hi):
            try: return max(lo, min(float(b.get(k, d)), hi))
            except (TypeError, ValueError): return d
        jid = b.get('id') if isinstance(b.get('id'), str) and JOB_ID.match(b['id']) else secrets.token_hex(5)
        j = new_job(jid, target, str(b.get('client') or 'a chat')[:80], code, files,
                    num('timeout', 600, 1, 3600), num('wait_open', 30, 0, 3600))
        t = now()
        with COND:
            if jid in JOBS: return self._send(409, {'error': f'job {jid} already exists'})
            JOBS[jid] = j; QUEUE.append(jid)
            f = look(target, t)
            r = public(j, t)
            r.update(id=jid, files=open_files(t), ambiguous=f['amb'])
            COND.notify_all()
        log('queued', id=jid, client=j['client'], file=label(target), bytes=len(code) + sum(map(len, files.values())))
        return self._send(200, r)

    # ---- the plugin window's routes ----

    def _plugin(self, path):
        o = self.headers.get('Origin')
        if o is not None and o not in PLUGIN_ORIGINS:
            say(f'refused POST {path} from origin {o}'); return self._send(403)
        given = parse_qs(urlparse(self.path).query).get('s', [''])[0]
        if not hmac.compare_digest(given.encode(), SECRET.encode()):   # before reading any body
            say(f'refused POST {path}: wrong plugin secret (an old copy of the plugin?)')
            return self._send(401, {'error': 'This copy of the plugin is out of date. Close it and run it again.'}, cors=True)
        code, b = self._body()
        if b is None: return self._send(code, cors=True)
        s = str(b.get('session') or '')[:64]
        if not s: return self._send(400, cors=True)
        if path == '/plugin/poll': return self._poll(s, b)
        jid, t = str(b.get('id') or ''), now()
        with COND:
            w, j = WINDOWS.get(s), JOBS.get(jid)
            if w: w['last'] = t
            if path == '/plugin/state':
                if w: w['paused'] = bool(b.get('paused')); log('pause' if w['paused'] else 'resume', file=w['name']); COND.notify_all()
                return self._send(200, {}, cors=True)
            if path == '/plugin/bye':   # the window is closing (best effort: sent as it unloads)
                if w: self._bye(w, t)
                return self._send(200, {}, cors=True)
            if j is None and path in ('/plugin/beat', '/plugin/result') and JOB_ID.match(jid):
                j = adopt(s, jid, b, t)   # a job from before a restart: keep its file busy until it ends
                w = WINDOWS.get(s)
            if w and path == '/plugin/beat': refresh(w, b.get('file'), t)   # a running window's name stays current
            mine = j is not None and j['session'] == s
            if path == '/plugin/ack':
                if mine and j['state'] == 'offered' and b.get('decline'):
                    j['offers'] -= 1; requeue(j, 'declined')
                    return self._send(200, {'go': False}, cors=True)
                if mine and j['state'] == 'offered':
                    j.update(state='running', started=t, beat=t)
                    log('run', id=jid, client=j['client'], file=w['name'] if w else label(j['target']))
                    COND.notify_all()
                go = mine and j['state'] == 'running'   # a repeated ack is answered the same way
                return self._send(200, {'go': go}, cors=True)
            if path == '/plugin/beat':
                if mine and j['state'] == 'running': j['beat'] = t
                elif mine and j['state'] == 'failed' and not (w and w['polling']):
                    # given up on (went quiet, or timed out) but still running: hold its file again until it ends.
                    # Never for a finished job, and never for a window that is polling (it is idle, so not running).
                    j['stuck'], j['beat'] = True, t
                    if w and not w['busy']: w['busy'] = jid; log('still_running', id=jid); COND.notify_all()
                return self._send(200, {}, cors=True)
            if path == '/plugin/result':
                out = b.get('out')
                if not isinstance(out, dict) or not isinstance(out.get('ok'), bool):
                    return self._send(400, {'error': 'bad result'}, cors=True)
                return self._send(*self._result(s, w, j, out), cors=True)
        self._send(404, cors=True)

    def _result(self, s, w, j, out):
        """Called with COND held. Accepts a result once, from the window running the job."""
        if j is None or j['session'] != s:
            say(f'ignored a result for job {j["id"] if j else "?"}: not running in that window')
            return 404, {'error': 'not a job this window is running'}
        if j['state'] == 'running':
            finish(j, 'done', out=out); return 200, {}
        if j['state'] == 'failed':   # a late result for a job given up on: the window is free again
            if w and w['busy'] == j['id']: w['busy'] = None
            log('late_result', id=j['id'], ok=out['ok']); COND.notify_all()
            return 200, {'late': True}
        return 404, {'error': 'that job is not running yet'}

    def _bye(self, w, t):
        j = JOBS.get(w['busy']) if w['busy'] else None
        if j and j['state'] == 'offered': requeue(j, 'window closed')
        elif j and j['state'] == 'running':
            finish(j, 'failed', error='the plugin window was closed while running it. It may have partly run: '
                                      'check the file before running it again.')
        w['busy'] = None; w['closed'] = True
        log('window_closed', file=w['name'], session=w['session'][:8]); COND.notify_all()

    def _poll(self, s, b):
        f = b.get('file')
        if not isinstance(f, dict) or not isinstance(f.get('name'), str):
            return self._send(400, {'error': 'no file'}, cors=True)
        try: hold = max(0.0, min(float(b.get('hold', POLL_HOLD)), POLL_HOLD))
        except (TypeError, ValueError): hold = POLL_HOLD
        t = now()
        with COND:
            w = window(s, f, t)
            w.update(editor=str(f.get('editor') or '')[:20], closed=False,
                     version=str(b.get('version') or '')[:20], paused=bool(b.get('paused')))
            self._settle(s, w, b)
            w['polling'] += 1
            COND.notify_all()
            j = None
            try:
                end = t + hold
                while True:
                    j = pick(w, now())
                    if j: offer(j, w, now()); break
                    if now() >= end or w.get('closed'): break
                    COND.wait(end - now())
            finally:
                w['polling'] -= 1; w['last'] = now()
            r = {'job': None, 'notice': notice(w, now()), 'waiting': sum(match(JOBS[x]['target'], w) for x in QUEUE)}
            if j:
                r['job'] = {'id': j['id'], 'code': j['code'], 'files': j['files'], 'target': j['target'],
                            'client': j['client'], 'timeout': j['timeout']}
        if not self._send(200, r, cors=True) and j:
            with COND:
                if j['state'] == 'offered' and j['session'] == s: requeue(j, 'delivery failed')

    def _settle(self, s, w, b):
        """A window polls only when it is idle, so whatever the helper thinks it is doing gets settled here.
        Called with COND held."""
        und = b.get('undelivered')   # it ran a job but couldn't hand the result over at the time
        if isinstance(und, dict) and isinstance(und.get('out'), dict) and isinstance(und['out'].get('ok'), bool):
            uid = str(und.get('id'))
            uj = JOBS.get(uid) or (adopt(s, uid, und, now()) if JOB_ID.match(uid) else None)
            self._result(s, w, uj, und['out'])
        uns = JOBS.get(str(b.get('unstarted') or ''))   # it never heard "go" for this job, so it never ran it
        if uns and uns['session'] == s and uns['state'] in ('offered', 'running'):
            requeue(uns, 'window never started it')
        j = JOBS.get(w['busy']) if w['busy'] else None
        if j and j['state'] == 'offered':
            requeue(j, 'offer lost')   # it polls again, so it never got that job
        elif j and j['state'] == 'running':
            finish(j, 'failed', error='the plugin window moved on without reporting this job. It may have partly run: '
                                      'check the file before running it again.')
        elif j and j.get('stuck'):
            w['busy'] = None   # a timed-out job's window is idle again


def valid_file(f): return isinstance(f, dict) and isinstance(f.get('name'), str)

def refresh(w, f, t):
    if not valid_file(f): return
    key = f.get('key').strip() if isinstance(f.get('key'), str) and f.get('key').strip() else None
    w.update(name=f['name'][:300], key=key, last=t, gone=None)

def window(s, f, t):
    """The record for window s, made on first contact and refreshed with its file. Called with COND held."""
    w = WINDOWS.get(s)
    if w is None:
        w = WINDOWS[s] = {'session': s, 'first': t, 'polling': 0, 'busy': None, 'done': 0, 'gone': None, 'closed': False,
                          'name': '', 'key': None, 'editor': '', 'version': '', 'paused': False, 'last': t}
        refresh(w, f, t)
        log('window', file=w['name'], key=w['key'], session=s[:8])
    else:
        refresh(w, f, t)
    return w

def adopt(s, jid, b, t):
    """A beat or result for a job this helper never queued: it was running when the helper restarted.
    Record it as running, so its file runs nothing else until it ends. Called with COND held."""
    if not valid_file(b.get('file')): return None
    if WINDOWS.get(s) and WINDOWS[s]['polling']: return None   # a polling window is idle: these are stray beats
    w = window(s, b['file'], t)
    if w['busy'] and w['busy'] != jid: return None
    def num(k, d):
        try: return max(0.0, min(float(b.get(k, d)), 3600.0))
        except (TypeError, ValueError): return d
    target = {'name': w['name'], **({'key': w['key']} if w['key'] else {})}
    j = new_job(jid, target, str(b.get('client') or 'a chat')[:80] + ' (before a helper restart)',
                timeout=num('timeout', 600), state='running')
    j.update(session=s, offered=t, offers=1, started=t - num('elapsed', 0), beat=t, orphan=True)
    JOBS[jid] = j; w['busy'] = jid
    log('adopted', id=jid, file=w['name'], session=s[:8])
    COND.notify_all()
    return j

def notice(w, t):
    if w['version'] and w['version'] != VERSION:
        return f'The helper is {VERSION} and this plugin is {w["version"]}: close the plugin and run it again.'
    twins = [x for x in WINDOWS.values() if x is not w and alive(x, t) and x['name'] == w['name']
             and (x['key'] is None or w['key'] is None or x['key'] != w['key'])]
    if twins: return 'Another open file has this exact name, so jobs that name it are refused. Rename one.'
    return None

def status():
    t = now()
    with COND:
        wins = []
        for w in sorted(WINDOWS.values(), key=lambda w: w['name']):
            if w['gone']: continue
            j = JOBS.get(w['busy']) if w['busy'] else None
            wins.append({'file': w['name'], 'key': w['key'], 'paused': w['paused'], 'done': w['done'],
                         'seen_s': 0 if w['polling'] else round(t - w['last']), 'version': w['version'],
                         'running': None if not j else {'job': j['id'], 'client': j['client'], 'state': j['state'],
                                                        'stuck': bool(j.get('stuck')),
                                                        's': round(t - (j['started'] or j['offered'] or t)),
                                                        'beat_s': round(t - j['beat']) if j['beat'] else None}})
        queued = [{'job': x, 'file': label(JOBS[x]['target']), 'client': JOBS[x]['client'],
                   'waited_s': round(t - JOBS[x]['created'])} for x in QUEUE]
        recent = sorted((j for j in JOBS.values() if j['state'] in TERMINAL), key=lambda j: -j['finished'])[:15]
        recent = [{'job': j['id'], 'file': label(j['target']), 'client': j['client'], 'state': j['state'],
                   'ok': isinstance(j['out'], dict) and j['out'].get('ok') is True,
                   'ms': round((j['finished'] - j['started']) * 1000) if j['started'] else None,
                   'ago_s': round(t - j['finished']), 'error': (j['error'] or '')[:160] or None} for j in recent]
    return {'app': APP, 'version': VERSION, 'port': PORT, 'pid': os.getpid(), 'up_s': round(t - STARTED),
            'windows': wins, 'queued': queued, 'recent': recent}


# ---------------- start-up ----------------

def secret_file(name):
    path = os.path.join(STATE, name)
    try:
        with open(path) as fh: v = fh.read().strip()
        if len(v) >= 32: return v
    except OSError: pass
    v = secrets.token_hex(24)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as fh: fh.write(v)
    return v

def render_plugin():
    """Writes plugin/ from plugin-src/ with this port, version and secret. Figma reads it each time the plugin runs."""
    os.makedirs(PLUGIN, mode=0o700, exist_ok=True)
    for name in ('manifest.json', 'code.js', 'ui.html'):
        with open(os.path.join(SRC, name)) as fh: text = fh.read()
        text = text.replace('__PORT__', str(PORT)).replace('__VERSION__', VERSION).replace('__PLUGIN_SECRET__', SECRET)
        dst = os.path.join(PLUGIN, name)
        try:
            with open(dst) as fh:
                if fh.read() == text: continue
        except OSError: pass
        fd = os.open(dst + '.tmp', os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'w') as fh: fh.write(text)
        os.replace(dst + '.tmp', dst)

def notify():
    with COND: COND.notify_all()

def main():
    global TOKEN, SECRET, SETTLED_AT
    os.makedirs(STATE, mode=0o700, exist_ok=True)
    lock = open(os.path.join(STATE, 'helper.lock'), 'a+')
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock.seek(0); print(f'already running (pid {lock.read().strip() or "?"})', flush=True); sys.exit(0)
    lock.seek(0); lock.truncate(); lock.write(str(os.getpid())); lock.flush()
    TOKEN, SECRET = secret_file('token'), secret_file('plugin-secret')
    render_plugin()
    clean = os.path.join(STATE, 'clean-exit')
    if os.path.exists(os.path.join(STATE, 'bridge.log')) and not os.path.exists(clean):
        SETTLED_AT = now() + SETTLE   # the last helper didn't stop cleanly: a window may still be mid-job
        threading.Timer(SETTLE + 0.05, notify).start()
    if os.path.exists(clean): os.unlink(clean)
    try:
        httpd = ThreadingHTTPServer(('127.0.0.1', PORT), H)
    except OSError as e:
        print(f'port {PORT} is taken by another program ({e}). Set FIGMA_BRIDGE_PORT to move the bridge.', flush=True)
        sys.exit(3)
    httpd.daemon_threads = True
    threading.Thread(target=reap, daemon=True).start()
    signal.signal(signal.SIGTERM, lambda *a: threading.Thread(target=httpd.shutdown, daemon=True).start())
    log('start', version=VERSION, pid=os.getpid(), port=PORT)
    print(f'pitch.dog Figma Bridge {VERSION} on http://127.0.0.1:{PORT} (pid {os.getpid()})', flush=True)
    try: httpd.serve_forever()
    except KeyboardInterrupt: pass
    with COND:
        mid_job = [j['id'] for j in JOBS.values() if j['state'] in ('offered', 'running')]
    if not mid_job: open(clean, 'w').close()
    log('exit', pid=os.getpid(), mid_job=mid_job or None)

if __name__ == '__main__':
    main()
