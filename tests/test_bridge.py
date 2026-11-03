#!/usr/bin/env python3
"""Tests the bridge without Figma: fake plugin windows stand in for Figma files.

  python3 tests/test_bridge.py        # about a minute

Runs a helper on a free port with its own temporary home (the real one, its token and its
plugin folder are left alone) and short timeouts, then checks routing, queues, every failure
path, the guards, and figrun.py. The plugin's own JavaScript is checked separately in a
browser (tests/harness.html); here, the fake windows follow the same rules as code.js.
"""
import base64, hashlib, http.client, importlib, json, os, secrets, shutil, signal, socket, subprocess, sys, tempfile, threading, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FAILS, PASSES = [], []

def check(name, ok, detail=''):
    print(('ok    ' if ok else 'FAIL  ') + name + ('' if ok or not detail else f'  ({detail})'), flush=True)
    (PASSES if ok else FAILS).append(name)

def until(fn, timeout=10, step=0.05):
    t0 = time.time()
    while time.time() - t0 < timeout:
        v = fn()
        if v: return v
        time.sleep(step)
    return fn()

def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); return s.getsockname()[1]

PORT = free_port()
HOME = tempfile.mkdtemp(prefix='figma-bridge-test-')
ENV = {'FIGMA_BRIDGE_PORT': str(PORT), 'FIGMA_BRIDGE_HOME': HOME, 'FIGMA_BRIDGE_POLL_HOLD': '1',
       'FIGMA_BRIDGE_ACK_TIMEOUT': '1', 'FIGMA_BRIDGE_BEAT_TIMEOUT': '2', 'FIGMA_BRIDGE_WINDOW_TTL': '3',
       'FIGMA_BRIDGE_CLIENT_TTL': '3', 'FIGMA_BRIDGE_RESULT_TTL': '60', 'FIGMA_BRIDGE_SETTLE': '1', 'FIGMA_BRIDGE_REJOIN': '8'}
os.environ.update(ENV)
os.environ.pop('FIGMA_BRIDGE_FILE', None); os.environ.pop('FIGMA_BRIDGE_KEY', None)
sys.path.insert(0, ROOT)
figrun = importlib.import_module('figrun')
SERVER = os.path.join(ROOT, 'server.py')
VERSION = None
SECRET = None

def req(method, path, body=None, headers=None, timeout=10, host=None):
    c = http.client.HTTPConnection('127.0.0.1', PORT, timeout=timeout)
    h = {'Host': host or f'127.0.0.1:{PORT}'}
    h.update(headers or {})
    data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
    try:
        c.request(method, path, body=data, headers=h)
        r = c.getresponse(); raw = r.read()
        try: j = json.loads(raw) if raw else {}
        except ValueError: j = {}
        return r.status, j, dict(r.getheaders())
    finally: c.close()

def token(): return open(os.path.join(HOME, 'state', 'token')).read().strip()
def T(): return {'X-Bridge-Token': token(), 'Content-Type': 'application/json'}

def start_helper():
    out = open(os.path.join(HOME, 'test-helper.out'), 'a')
    p = subprocess.Popen([sys.executable, '-I', SERVER], env=dict(os.environ), stdout=out, stderr=out)
    until(lambda: figrun.ping(), 10)
    return p

def stop_helper(p, sig=signal.SIGTERM):
    p.send_signal(sig)
    try: return p.wait(timeout=5)
    except subprocess.TimeoutExpired: p.kill(); return p.wait()


class Win(threading.Thread):
    """A fake plugin window. Job code is JSON: {"ret": x, "sleep": s, "throw": msg, "big": n, "pngs": {...}}."""
    def __init__(self, name, key=None, mode='normal', freeze=2.5):
        super().__init__(daemon=True)
        self.name, self.key, self.mode, self.freeze = name, key, mode, freeze
        self.session = secrets.token_hex(12)
        self.paused, self.stopped = False, False
        self.ran, self.got, self.declined, self.notices, self.late = [], [], [], [], []
        self.report, self.once = {}, None   # once: 'lostack', 'undelivered', 'moveon', 'bye', 'sleepy' or 'held', next job only
        self.release = threading.Event()    # 'held': the result goes only once this is set
        self.start()

    def post(self, path, body, timeout=10):
        return req('POST', f'{path}?s={SECRET}', dict(body, session=self.session), {'Origin': 'null', 'Content-Type': 'text/plain'}, timeout)

    def pause(self, on):
        self.paused = on; self.post('/plugin/state', {'paused': on})

    def run(self):
        while not self.stopped:
            try:
                st, r, _ = self.post('/plugin/poll', dict({'file': self.file(), 'version': VERSION, 'paused': self.paused}, **self.report))
            except OSError:
                time.sleep(0.2); continue
            if st != 200: time.sleep(0.2); continue
            self.report = {}
            if r.get('notice'): self.notices.append(r['notice'])
            if r.get('job'):
                try: self.handle(r['job'])
                except OSError: time.sleep(0.2)   # the helper went away mid-job

    def file(self): return {'name': self.name, 'key': self.key, 'editor': 'figma'}

    def handle(self, job):
        self.got.append(job['id'])
        once, self.once = self.once, None
        if self.mode == 'freeze': time.sleep(self.freeze)
        if self.paused:
            self.post('/plugin/ack', {'id': job['id'], 'decline': True}); return
        st, a, _ = self.post('/plugin/ack', {'id': job['id']})
        if once == 'lostack':   # the helper said go, but the answer never arrived: don't run, say so
            self.report = {'unstarted': job['id']}; return
        if not a.get('go'): self.declined.append(job['id']); return
        if once == 'bye':
            self.ran.append((job['id'], time.time(), None)); self.post('/plugin/bye', {}); self.stopped = True; return
        t0, spec = time.time(), json.loads(job['code'])
        tg = job['target']
        same = tg.get('key') == self.key if (tg.get('key') and self.key) else tg.get('name') == self.name
        if self.mode == 'nobeat':   # the window closes mid-job
            self.ran.append((job['id'], t0, None)); self.stopped = True; return
        end = t0 + spec.get('sleep', 0)
        while time.time() < end:
            time.sleep(min(0.5, max(0, end - time.time())))
            if once == 'sleepy' and time.time() - t0 < 3: continue   # the Mac sleeps: no beats for 3 s
            if time.time() < end:
                try: self.post('/plugin/beat', {'id': job['id'], 'file': self.file(), 'client': job['client'],
                                                 'timeout': job['timeout'], 'elapsed': time.time() - t0})
                except OSError: pass
        if not same: out = {'ok': False, 'error': 'wrong file'}
        elif 'throw' in spec: out = {'ok': False, 'error': spec['throw']}
        else:
            res = {'file': self.name, 'ret': spec.get('ret')}
            if job.get('files'): res['attached'] = {k: hashlib.sha256(base64.b64decode(v)).hexdigest() for k, v in job['files'].items()}
            if 'pngs' in spec: res['pngs'] = spec['pngs']
            if 'big' in spec: res['big'] = 'é' * spec['big']
            out = {'ok': True, 'result': res}
        self.ran.append((job['id'], t0, time.time()))
        if once == 'undelivered': self.report = {'undelivered': {'id': job['id'], 'out': out, 'file': self.file()}}; return
        if once == 'held': self.release.wait(30)   # the helper is away; the window holds the result
        if once == 'moveon': return
        for _ in range(20):
            try:
                st, r, _ = self.post('/plugin/result', {'id': job['id'], 'out': out, 'file': self.file()}, timeout=30)
                if r.get('late'): self.late.append(job['id'])
                return
            except OSError: time.sleep(0.25)

    def ids(self): return [r[0] for r in self.ran]
    def close(self): self.stopped = True


def job(**spec): return json.dumps(spec)

def enqueue(target, spec, client='test', wait_open=30, timeout=60):
    st, r, _ = req('POST', '/enqueue', {'code': job(**spec), 'file': target, 'client': client,
                                         'wait_open': wait_open, 'timeout': timeout}, T())
    return r.get('id')

def result(jid, wait=20):
    return req('GET', f'/result?id={jid}&wait={wait}', headers=T(), timeout=wait + 10)[1]

def result_done(jid, limit=30):
    t0 = time.time()
    while time.time() - t0 < limit:
        r = result(jid, 5)
        if r.get('state') in ('done', 'failed', 'cancelled', 'expired'): return r
    return r


def main():
    global VERSION, SECRET
    p = start_helper()
    wins = []
    def W(*a, **k):
        w = Win(*a, **k); wins.append(w); return w
    try:
        # ---- start-up and the guards ----
        ping = figrun.ping(); VERSION = ping['version']
        check('the helper answers /ping', ping['app'] == 'pitchdog-figma-bridge')
        SECRET = open(os.path.join(HOME, 'state', 'plugin-secret')).read().strip()
        man = json.load(open(os.path.join(HOME, 'plugin', 'manifest.json')))
        ui = open(os.path.join(HOME, 'plugin', 'ui.html')).read()
        check('the plugin manifest names this port', man['networkAccess']['devAllowedDomains'] == [f'http://localhost:{PORT}'])
        check('ui.html carries the secret, version and port', SECRET in ui and f"'{VERSION}'" in ui and f'localhost:{PORT}' in ui)
        check('no placeholder is left in the plugin', not any('__' + x in open(os.path.join(HOME, 'plugin', f)).read()
              for f in ('manifest.json', 'code.js', 'ui.html') for x in ('PORT__', 'VERSION__', 'PLUGIN_SECRET__')))
        modes = {f: oct(os.stat(os.path.join(HOME, 'state', f)).st_mode & 0o777) for f in ('token', 'plugin-secret')}
        check('the token and secret are private (600)', set(modes.values()) == {'0o600'}, str(modes))
        check('a second helper bows out', subprocess.run([sys.executable, '-I', SERVER], env=dict(os.environ),
              capture_output=True, text=True, timeout=10).stdout.startswith('already running'))
        check('/status refuses no token', req('GET', '/status')[0] == 403)
        check('/status refuses a web page, even with the token', req('GET', '/status', headers=dict(T(), Origin='https://evil.example'))[0] == 403)
        check('/enqueue refuses no token', req('POST', '/enqueue', {'code': 'x', 'file': {'name': 'A'}})[0] == 403)
        check('a foreign Host is refused (DNS rebinding)', req('GET', '/ping', host=f'evil.example:{PORT}')[0] == 403)
        probe = {'session': 'probe', 'file': {'name': 'probe'}}
        check('a wrong plugin secret is refused', req('POST', '/plugin/poll?s=nope', probe, {'Origin': 'null'})[0] == 401)
        check('a plugin call with no secret is refused', req('POST', '/plugin/poll', dict(probe, secret=SECRET), {'Origin': 'null'})[0] == 401)
        check('a web page origin is refused on plugin routes', req('POST', f'/plugin/poll?s={SECRET}', probe, {'Origin': 'https://evil.example'})[0] == 403)
        check('a body that is not an object is refused, not a crash', req('POST', f'/plugin/poll?s={SECRET}', b'[1,2]', {'Origin': 'null'})[0] == 400
              and req('POST', '/enqueue', b'"x"', T())[0] == 400 and figrun.ping())
        st, _, hd = req('OPTIONS', '/plugin/poll', headers={'Origin': 'null', 'Access-Control-Request-Private-Network': 'true'})
        check('a plugin-window preflight is granted, private network included',
              st == 204 and hd.get('Access-Control-Allow-Private-Network') == 'true')
        check('a web page preflight is refused', req('OPTIONS', '/plugin/poll', headers={'Origin': 'https://evil.example'})[0] == 403)
        check('a job with no target is refused', req('POST', '/enqueue', {'code': 'x', 'file': {}}, T())[0] == 400)
        r = figrun.call('return 1')
        check('figrun with no target runs nothing', not r['ok'] and 'no target file' in r['error'] and r['state'] == 'not run', str(r))

        # ---- routing ----
        A, B = W('File A', 'keyA'), W('File B', 'keyB')
        r = figrun.call(job(ret=1), file='File A', client='chat 1')
        check('a job runs in the file it names', r.get('ok') and r['result']['file'] == 'File A', str(r))
        r = figrun.call(job(ret=2), file='File B', client='chat 2')
        check('and only there', r.get('ok') and r['result']['file'] == 'File B' and len(A.ran) == 1)
        r = figrun.call(job(ret=3), file='Old name of A', key='https://www.figma.com/design/keyA/Old-name?node-id=1-2')
        check('a key (from a URL) wins over a stale name', r.get('ok') and r['result']['file'] == 'File A', str(r))
        r = figrun.call(job(ret=4), key='keyB')
        check('a key alone is enough', r.get('ok') and r['result']['file'] == 'File B', str(r))

        done_at = {}
        def timed(name, spec):
            figrun.call(job(**spec), file=name); done_at[name] = time.time()
        ts = [threading.Thread(target=timed, args=('File A', {'sleep': 1.5})), threading.Thread(target=timed, args=('File B', {}))]
        t0 = time.time(); [t.start() for t in ts]; [t.join() for t in ts]
        check('two files run side by side', done_at['File B'] - t0 < 1.0 < done_at['File A'] - t0, str({k: round(v - t0, 2) for k, v in done_at.items()}))

        A.pause(True)
        order = [enqueue({'name': 'File A'}, {'ret': i, 'sleep': 0.1}, client=f'chat {i % 2}') for i in range(6)]
        polls = [threading.Thread(target=result_done, args=(j,)) for j in order]
        [t.start() for t in polls]; time.sleep(0.3); A.pause(False); [t.join() for t in polls]
        ran = [x for x in A.ran if x[0] in order]
        check('one file runs its jobs oldest first', [x[0] for x in ran] == order, str([x[0] for x in ran]))
        check('one at a time', all(ran[i][2] <= ran[i + 1][1] for i in range(len(ran) - 1)))

        results, lock = [], threading.Lock()
        def chat(n):
            for i in range(15):
                f = ('File A', 'File B')[(i + n) % 2]
                r = figrun.call(job(ret=f'{n}-{i}'), file=f, client=f'chat {n}')
                with lock: results.append((f, f'{n}-{i}', r))
        ts = [threading.Thread(target=chat, args=(n,)) for n in (1, 2)]
        [t.start() for t in ts]; [t.join() for t in ts]
        check('two chats, 30 jobs, two files: every answer right',
              len(results) == 30 and all(r.get('ok') and r['result']['file'] == f and r['result']['ret'] == v for f, v, r in results))
        every = A.ids() + B.ids()
        check('no job ran twice', len(every) == len(set(every)))

        # ---- when things go wrong ----
        t0 = time.time()
        r = figrun.call(job(ret=1), file='File C', wait_open=1)
        check('a file that is not open fails fast, naming the open files',
              not r['ok'] and r['state'] == 'failed' and 'not open' in r['error'] and 'File A' in r['error'] and time.time() - t0 < 4, str(r)[:200])
        threading.Timer(1.0, lambda: W('File D')).start()
        r = figrun.call(job(ret='d'), file='File D', wait_open=5)
        check('a job waits for its file to open', r.get('ok') and r['result']['file'] == 'File D', str(r))
        A.pause(True)
        r = figrun.call(job(ret=1), file='File A', wait_open=1)
        check('a paused file fails its jobs, saying so', not r['ok'] and 'paused' in r['error'], str(r)[:200])
        A.pause(False)
        W('Twin', 'k1'); t2 = W('Twin', 'k2'); time.sleep(0.3)
        r = figrun.call(job(ret=1), file='Twin', wait_open=1)
        check('two open files with one name: jobs by name are refused', not r['ok'] and 'match' in r['error'], str(r)[:200])
        check('both windows are warned', 'exact name' in ' '.join(until(lambda: t2.notices, 3) or []))
        r = figrun.call(job(ret=1), file='Twin', key='k2')
        check('a key still reaches the right twin', r.get('ok') and len(t2.ran) == 1, str(r)[:200])

        F1 = W('File F', 'kF', mode='freeze', freeze=2.5)
        jid = enqueue({'name': 'File F'}, {'ret': 'f'})
        until(lambda: F1.got, 5)
        F2 = W('File F', 'kF')   # the same file, in a second window
        r = result_done(jid)
        until(lambda: F1.declined, 5)
        check('a job its window never acknowledged goes to another window of the file',
              r.get('ok') and F2.ids() == [jid], str(r)[:200])
        check('the late window is told not to run it, so it ran once', F1.declined == [jid] and F1.ids() == [])
        F1.close(); F2.close()

        G = W('File G', mode='nobeat')
        t0 = time.time()
        r = figrun.call(job(ret=1), file='File G')
        check('a window that closes mid-job fails it, warning it may have partly run',
              not r['ok'] and 'quiet' in r['error'] and 'partly' in r['error'] and time.time() - t0 < 6, str(r)[:200])
        st, body, _ = req('POST', f'/plugin/result?s={SECRET}', {'session': G.session, 'id': r['job'], 'out': {'ok': True, 'result': 1}},
                          {'Origin': 'null'})
        check('its result, if it ever came, is logged as late and changes nothing', st == 200 and body.get('late')
              and result(r['job'], 0)['state'] == 'failed')

        H = W('File H')
        r = figrun.call(job(sleep=3, ret='slow'), file='File H', timeout=1)
        check('a job past its timeout fails, saying it may still be running', not r['ok'] and 'timed out' in r['error'], str(r)[:200])
        s = figrun._req('GET', '/status')[1]
        hw = [w for w in s['windows'] if w['file'] == 'File H'][0]
        check('--status shows the window as stuck on it', hw['running'] and hw['running']['stuck'], str(hw))
        t0 = time.time()
        r2 = figrun.call(job(ret='next'), file='File H')
        check('the next job waits for the late result, then runs', r2.get('ok') and time.time() - t0 > 0.5 and H.late, str(r2)[:200])

        jid = enqueue({'name': 'File E'}, {'ret': 'e'}, wait_open=60)
        time.sleep(4.5)
        E = W('File E'); time.sleep(1.5)
        r = result(jid, 0)
        check('a job whose chat stopped asking expires, and never runs later', r['state'] == 'expired' and not E.ran, str(r)[:200])
        jid = enqueue({'name': 'File I'}, {'ret': 'i'}, wait_open=60)
        st, c, _ = req('POST', '/cancel', {'id': jid}, T())
        I = W('File I'); time.sleep(1.5)
        check('a cancelled job never runs', c.get('cancelled') and result(jid, 0)['state'] == 'cancelled' and not I.ran)

        jid = enqueue({'name': 'File B'}, {'sleep': 0.6, 'ret': 'once'})
        until(lambda: jid in B.got, 5)
        st1 = req('POST', f'/plugin/result?s={SECRET}', {'session': A.session, 'id': jid, 'out': {'ok': True, 'result': 'forged'}}, {'Origin': 'null'})[0]
        r = result_done(jid)
        st2 = req('POST', f'/plugin/result?s={SECRET}', {'session': B.session, 'id': jid, 'out': {'ok': True, 'result': 'again'}}, {'Origin': 'null'})[0]
        check('another window cannot answer a job', st1 == 404 and r['result']['ret'] == 'once', str(r)[:120])
        check('a job is answered once', st2 == 404)
        r = figrun.call(job(throw='boom'), file='File A')
        check('a script that throws comes back as an error, state done', not r['ok'] and r['state'] == 'done' and 'boom' in r['error'])

        # ---- the 3 November review's findings ----
        check('a branch URL targets the branch, not the main file',
              figrun.key_from('https://www.figma.com/design/MAIN1/branch/BR22/Name?node-id=1-2') == 'BR22'
              and figrun.key_from('https://www.figma.com/design/MAIN1/Name?node-id=1-2') == 'MAIN1')
        half = 'half \ud83d emoji'
        W(f'Surrogate {half}')
        r = figrun.call(job(ret=half), file=f'Surrogate {half}')
        check('half an emoji, in a file name and in a result, comes back intact', r.get('ok') and r['result']['ret'] == half, str(r)[:200])
        t0 = time.time(); r = figrun.call(job(ret=1), file='Nowhere \udc80', wait_open=1)
        check('and the deadlines still work after it', not r['ok'] and 'not open' in r['error'] and time.time() - t0 < 4, str(r)[:160])
        r = figrun.call(job(ret=1), file=' File A', wait_open=1)
        check('names match exactly, spaces included', not r['ok'] and 'not open' in r['error'])
        K1, K2 = W('File K', 'kK'), W('File K', 'kK'); time.sleep(0.3)
        figrun.call(job(sleep=3, ret='slow'), file='File K', timeout=1)   # one window is now stuck, the other idle
        t0 = time.time(); r = figrun.call(job(ret='k2'), file='File K', wait_open=1)
        check('a stuck window holds its file only until the wait runs out, and says why',
              not r['ok'] and 'stuck' in r['error'] and time.time() - t0 < 3.5 and r['job'] not in K1.ids() + K2.ids(), str(r)[:200])
        L = W('File L'); L.once = 'lostack'; time.sleep(0.3)
        r = figrun.call(job(ret='l'), file='File L')
        check('a job whose "go" was lost is requeued, then runs once', r.get('ok') and L.ids() == [r['job']] and L.got == [r['job']] * 2, str(r)[:200])
        U = W('File U'); U.once = 'undelivered'; time.sleep(0.3)
        r = figrun.call(job(ret='u'), file='File U')
        check('a result handed over on the next poll still reaches its chat', r.get('ok') and r['result']['ret'] == 'u', str(r)[:200])
        M = W('File M'); M.once = 'moveon'; time.sleep(0.3)
        t0 = time.time(); r = figrun.call(job(ret='m'), file='File M')
        check('a window that moves on without reporting fails the job at once, saying it may have run',
              not r['ok'] and 'moved on' in r['error'] and 'partly run' in r['error'] and time.time() - t0 < 3, str(r)[:200])
        Y = W('File Y'); Y.once = 'bye'; time.sleep(0.3)
        t0 = time.time(); r = figrun.call(job(ret='y'), file='File Y')
        check('closing the plugin mid-job fails the job at once, saying it may have partly run',
              not r['ok'] and 'closed' in r['error'] and time.time() - t0 < 2, str(r)[:200])
        W('File Y')   # Kay reopens it: same name, no key
        r = figrun.call(job(ret='y2'), file='File Y')
        check('the reopened window takes over at once (no clash with the closed one)', r.get('ok') and r['result']['ret'] == 'y2', str(r)[:200])
        try: figrun._lost_enqueue('ffffffffff', figrun.ping()['pid'], 'simulated'); said = ''
        except figrun.BridgeError as e: said = str(e)
        check('a lost /enqueue reply for a job the helper never got is reported as not run', said.endswith('Not run.'), said)
        jid = enqueue({'name': 'File A'}, {'ret': 'arrived'})
        st, r = figrun._lost_enqueue(jid, figrun.ping()['pid'], 'simulated')
        check('and one it did get is followed as usual', st == 200 and result_done(jid).get('ok'))

        # ---- the second review's findings ----
        Q1, Q2 = W('File Q', 'kQ'), W('File Q', 'kQ'); time.sleep(0.3)
        Q2.pause(True); Q1.once = 'sleepy'
        r = figrun.call(job(sleep=5, ret='q'), file='File Q')
        check('a window silent for longer than the beat timeout fails its job as quiet', not r['ok'] and 'quiet' in r['error'], str(r)[:160])
        Q2.pause(False); until(lambda: any(w['running'] for w in figrun._req('GET', '/status')[1]['windows'] if w['file'] == 'File Q'), 3)
        r2 = figrun.call(job(ret='q2'), file='File Q')
        runs = sorted(Q1.ran + Q2.ran, key=lambda x: x[1])
        check('when its beats come back, its file is held again: the next job waits for it',
              r2.get('ok') and len(runs) == 2 and runs[1][1] >= runs[0][2] - 0.05 and Q1.late, str([(x[0], x[1] % 100, x[2] and x[2] % 100) for x in runs]))
        Z = W('File Z', 'kZ'); time.sleep(0.3)
        rz = figrun.call(job(ret='z'), file='File Z')
        for _ in range(3):   # a stray timer keeps beating for the finished job (the 3 November live-Figma bug)
            req('POST', f'/plugin/beat?s={SECRET}', {'session': Z.session, 'id': rz['job'], 'file': Z.file()}, {'Origin': 'null'})
            time.sleep(0.2)
        for _ in range(3):   # and for a job the helper has already forgotten: no adopting from an idle window
            req('POST', f'/plugin/beat?s={SECRET}', {'session': Z.session, 'id': 'abcdef0123', 'file': Z.file()}, {'Origin': 'null'})
            time.sleep(0.2)
        zw = [w for w in figrun._req('GET', '/status')[1]['windows'] if w['file'] == 'File Z'][0]
        r2 = figrun.call(job(ret='z2'), file='File Z', wait_open=2)
        check('stray beats for a finished job never hold its file', rz.get('ok') and zw['running'] is None and r2.get('ok'), str(zw)[:200])
        R1, R2 = W('R old name', 'kR'), W('R new name', 'kR'); time.sleep(0.3)
        R2.pause(True)
        th = threading.Thread(target=lambda: figrun.call(job(sleep=2, ret='r1'), key='kR')); th.start()
        until(lambda: R1.got, 3); R2.pause(False)
        r = figrun.call(job(ret='r2'), file='R new name')
        th.join(10)
        runs = sorted(R1.ran + R2.ran, key=lambda x: x[1])
        check('a busy window showing an old name still holds its file', r.get('ok') and len(runs) == 2 and runs[1][1] >= runs[0][2] - 0.05,
              str([(x[0], x[1] % 100, x[2] and x[2] % 100) for x in runs]))

        # ---- figrun ----
        proj = os.path.join(HOME, 'project'); os.makedirs(os.path.join(proj, 'deep'))
        json.dump({'file': 'File A', 'client': 'Project chat'}, open(os.path.join(proj, '.figma-bridge.json'), 'w'))
        cli = lambda *a, cwd=os.path.join(proj, 'deep'): subprocess.run([sys.executable, os.path.join(ROOT, 'figrun.py'), *a],
                                                                          cwd=cwd, env=dict(os.environ), capture_output=True, text=True, timeout=60)
        c = cli('-e', job(ret='cli'))
        check('figrun finds .figma-bridge.json above the folder', c.returncode == 0 and json.loads(c.stdout)['result']['file'] == 'File A', c.stdout + c.stderr)
        c = cli('--file', 'Nowhere', '--wait-open', '1', '-e', job(ret=1))
        check('figrun exits 2 when the job did not run', c.returncode == 2 and 'not open' in c.stdout)
        c = cli('-e', job(throw='bad'))
        check('figrun exits 1 when the script threw', c.returncode == 1)
        c = cli('missing-script.js')
        check('a script that cannot be read exits 3 and runs nothing', c.returncode == 3 and 'Not run.' in c.stdout, c.stdout + c.stderr)
        c = cli('--out', '/no/such/dir/out.json', '-e', job(ret='kept'))
        check('an --out that cannot be written prints the whole result instead', c.returncode == 0 and '"kept"' in c.stdout, c.stdout + c.stderr)
        c = cli('--status')
        check('--status survives half an emoji in a file name', c.returncode == 0 and 'Surrogate' in c.stdout, c.stderr[-200:])
        c = cli('-e', job(big=40000))
        out = json.loads(c.stdout)
        check('a long result is saved, not cut', out.get('saved') and json.load(open(out['saved']))['result']['big'] == 'é' * 40000, c.stdout[:200])
        blob = os.path.join(HOME, 'hero.bin'); open(blob, 'wb').write(os.urandom(300000))
        c = cli('--attach', f'hero={blob}', '-e', job(ret='att'))
        check('--attach sends the file intact', json.loads(c.stdout)['result']['attached']['hero'] == hashlib.sha256(open(blob, 'rb').read()).hexdigest())
        c = cli('--status')
        check('--status lists the open files', 'Open files' in c.stdout and 'File A' in c.stdout and 'File B' in c.stdout, c.stdout[:300])
        r = figrun.call(job(ret='ü'), file='[Acme!] Crème Ọ̀kan ✨ v1.0') if W('[Acme!] Crème Ọ̀kan ✨ v1.0') else None
        check('names with accents and emoji route', r.get('ok') and r['result']['file'] == '[Acme!] Crème Ọ̀kan ✨ v1.0', str(r)[:200])

        PNG = b'\x89PNG\r\n\x1a\n not really a picture'; B64 = base64.b64encode(PNG).decode()
        root = os.path.join(HOME, 'allowed'); os.makedirs(root)
        inside, notes, victim = os.path.join(root, 'ok.png'), os.path.join(root, 'notes.txt'), os.path.join(HOME, 'victim.txt')
        open(victim, 'w').write('keep me')
        linked = os.path.join(HOME, 'linked.txt'); open(linked, 'w').write('keep me too')
        link = os.path.join(root, 'link.png'); os.symlink(linked, link)
        pngs = {inside: B64, victim: B64, notes: B64, link: B64, os.path.join(root, 'bad.png'): 'not base64!'}
        res = figrun.call(job(pngs=pngs), file='File A', roots=(root,))['result']
        check('returned images land only where the run allows',
              open(inside, 'rb').read() == PNG and open(victim).read() == 'keep me' and not os.path.exists(notes)
              and open(linked).read() == 'keep me too' and res.get('written') == [inside]
              and sorted(res.get('refused', [])) == sorted(x for x in pngs if x != inside), str(res)[:200])
        shot, extra = os.path.join(HOME, 'shot.png'), os.path.join(root, 'extra.png')
        res = figrun.call(job(pngs={shot: B64, extra: B64}), file='File A', files=(shot,), roots=())['result']
        check('a --shot writes only its own file', os.path.exists(shot) and not os.path.exists(extra) and res.get('refused') == [extra])
        nowhere = os.path.join(HOME, 'no-such-folder', 'x.png')
        r = figrun.call(job(pngs={nowhere: B64}), file='File A', files=(nowhere,), roots=())
        check('an image that cannot be written is refused with the reason, not a crash',
              r.get('ok') and r['result'].get('refused') == [nowhere] and nowhere in r['result'].get('write_errors', {}), str(r)[:200])

        # ---- restarts ----
        B.pause(True); time.sleep(0.2)
        jid = enqueue({'name': 'File B'}, {'ret': 'held'}, wait_open=60)
        c = cli('--stop')
        check('--stop refuses while jobs are waiting', c.returncode == 2 and 'Not stopped' in c.stdout, c.stdout)
        B.pause(False)
        result_done(jid)
        HW = W('File HR'); HW.once = 'held'; time.sleep(0.3)
        holder = {}
        th = threading.Thread(target=lambda: holder.update(r=figrun.call(job(sleep=0.3, ret='held'), file='File HR'))); th.start()
        until(lambda: HW.ran, 5); time.sleep(0.2)
        stop_helper(p, signal.SIGKILL); p = start_helper()
        HW.release.set(); th.join(30)
        r = holder.get('r', {})
        check('a result held through a helper crash still reaches its chat', r.get('ok') and r['result']['ret'] == 'held', str(r)[:200])
        J1, J2 = W('File J', 'kJ'), W('File J', 'kJ'); time.sleep(0.3)
        holder = {}
        th = threading.Thread(target=lambda: holder.update(r=figrun.call(job(sleep=2.5, ret='lost'), file='File J')))
        th.start(); until(lambda: J1.got or J2.got, 5); time.sleep(0.3)
        stop_helper(p, signal.SIGKILL)
        p = start_helper()
        r2 = figrun.call(job(ret='after'), file='File J', wait_open=10)
        th.join(40)
        r = holder.get('r', {})
        runs = sorted(J1.ran + J2.ran, key=lambda x: x[1])
        check('a job in flight when the helper dies still gets its real result (picked back up), and ran once',
              r.get('ok') and r['result']['ret'] == 'lost' and [x[0] for x in runs].count(r.get('job')) == 1, str(r)[:200])
        jid = enqueue({'name': 'Nowhere yet'}, {'ret': 'gone'}, wait_open=60)
        stop_helper(p, signal.SIGKILL); p = start_helper()
        figrun.REJOIN = 2
        try: figrun._wait(jid); said = ''
        except figrun.BridgeError as e: said = str(e)
        check('a job the restarted helper never hears of again comes back as "may or may not have run"',
              'may or may not have run' in said, said)
        check('after a crash, a job still running keeps its file busy; the next one waits for it',
              r2.get('ok') and len(runs) == 2 and runs[1][1] >= runs[0][2] - 0.05, str([(x[0], round(x[1] % 100, 2), round(x[2] % 100, 2)) for x in runs]))
        check('the plugin secret survives a restart', open(os.path.join(HOME, 'state', 'plugin-secret')).read().strip() == SECRET)
        r = figrun.call(job(ret='after'), file='File A', wait_open=10)
        check('windows reconnect to the new helper on their own', r.get('ok') and r['result']['file'] == 'File A', str(r)[:200])
        stop_helper(p)
        r = figrun.call(job(ret='auto'), file='File B', wait_open=10)
        check('figrun starts the helper when it is not running', r.get('ok') and r['result']['ret'] == 'auto', str(r)[:200])
        log = open(os.path.join(HOME, 'state', 'bridge.log')).read()
        check('the log records jobs but never code or script errors', '"ev": "done"' in log and '"ret"' not in log and 'boom' not in log)
    finally:
        for w in wins: w.close()
        try: figrun._req('POST', '/stop', {'force': True}, timeout=3)
        except Exception: pass
        if p.poll() is None: stop_helper(p)
        shutil.rmtree(HOME, ignore_errors=True)
    print(f'\n{len(PASSES)} passed, {len(FAILS)} failed' if FAILS else f'\nall {len(PASSES)} passed')
    sys.exit(1 if FAILS else 0)

if __name__ == '__main__':
    main()
