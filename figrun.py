#!/usr/bin/env python3
"""Run a Figma plugin-API script in one named Figma file, through the pitch.dog Figma Bridge.

  figrun.py --file "FILE NAME" script.js            # prints the JSON result
  figrun.py --file "FILE NAME" -e 'return figma.currentPage.name'
  echo 'return 1' | figrun.py --file "FILE NAME" -
  figrun.py --file "FILE NAME" --attach hero=/abs/hero.jpg script.js   # bridge.image('hero') in the script
  figrun.py --file "FILE NAME" --shot NODE_ID out.png [WIDTH]
  figrun.py --status           # the helper, open files, running and queued jobs, recent jobs
  figrun.py --cancel JOB       # a queued job (a running one can't be stopped)
  figrun.py --start | --stop [--force] | --restart [--force]

Which file: --file NAME (exact Figma file name), or --key KEY_OR_URL; without either, the
FIGMA_BRIDGE_FILE / FIGMA_BRIDGE_KEY environment variables, then the nearest .figma-bridge.json
above the working folder ({"file": "...", "key": "...", "client": "..."}). A job never runs
without a target, and runs only in a window whose file matches it.

Scripts are written like use_figma scripts: top-level await, `return` plain data. `bridge` is in
scope too: bridge.file(name) gives an --attach file's bytes, bridge.image(name) a Figma Image.
To get images back, return {pngs: {"/abs/path.png": figma.base64Encode(bytes)}}. They are written
only to the --shot file or to image paths under the working folder or an --into folder; any other
path is listed under result.refused, unwritten.

Output is one JSON object. One longer than 30,000 characters is saved to a file, and the printed
object names it. Exit status: 0 the script ran and returned; 1 it ran and threw; 2 it did not run,
or the bridge can't say whether it ran (the error says which); 3 usage.

Import it from Python: from figrun import call; call(code, file="FILE NAME").
"""
import argparse, base64, binascii, json, os, re, secrets, socket, subprocess, sys, tempfile, time, urllib.error, urllib.request

APP = 'pitchdog-figma-bridge'
HERE = os.path.dirname(os.path.abspath(__file__))
# ---- config: server.py reads the same two environment variables ----
PORT = int(os.environ.get('FIGMA_BRIDGE_PORT', 38700))
HOME = os.path.abspath(os.environ.get('FIGMA_BRIDGE_HOME') or HERE)
# ---------------------------------------------------------------------
URL = f'http://127.0.0.1:{PORT}'
IMAGE_EXT = ('.png', '.jpg', '.jpeg', '.webp', '.svg', '.pdf')
PRINT_LIMIT = 30000
TERMINAL = ('done', 'failed', 'cancelled', 'expired')

_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # localhost only: never via a proxy


class BridgeError(Exception):
    pass


def note(msg):
    print(f'figrun: {msg}', file=sys.stderr, flush=True)


def _token():
    try:
        with open(os.path.join(HOME, 'state', 'token')) as fh: return fh.read().strip()
    except OSError: return ''

def _req(method, path, body=None, timeout=40):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(URL + path, data=data, method=method,
                                 headers={'X-Bridge-Token': _token(), 'Content-Type': 'application/json'})
    try:
        with _OPENER.open(req, timeout=timeout) as r: return r.status, json.loads(r.read() or b'null')
    except urllib.error.HTTPError as e:
        try: return e.code, json.loads(e.read() or b'null')
        except ValueError: return e.code, None


# ---------------- the helper ----------------

def ping():
    """The helper's /ping, or None when nothing answers on the port."""
    try: st, r = _req('GET', '/ping', timeout=3)
    except (urllib.error.URLError, OSError): return None
    if st != 200 or not isinstance(r, dict) or r.get('app') != APP:
        raise BridgeError(f'something else is answering on port {PORT}, not the pitch.dog Figma Bridge')
    return r

def start_helper(wait=10):
    if ping(): return
    os.makedirs(os.path.join(HOME, 'state'), mode=0o700, exist_ok=True)
    out = open(os.path.join(HOME, 'state', 'helper.out'), 'a')
    env = dict(os.environ, FIGMA_BRIDGE_PORT=str(PORT), FIGMA_BRIDGE_HOME=HOME)
    subprocess.Popen([sys.executable, '-I', os.path.join(HERE, 'server.py')], cwd=HOME, env=env,
                     stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True, close_fds=True)
    t0 = time.time()
    while time.time() - t0 < wait:
        if ping() and _token(): return
        time.sleep(0.1)
    raise BridgeError(f'started the helper but it did not answer; see {os.path.join(HOME, "state", "helper.out")}')

def ensure_helper():
    p = ping()
    if p: return p
    if os.environ.get('FIGMA_BRIDGE_NO_AUTOSTART'):
        raise BridgeError(f'the helper is not running: python3 {os.path.join(HERE, "server.py")}')
    note('starting the helper')
    start_helper()
    return ping()


# ---------------- which file ----------------

def key_from(s):
    """A file key from a Figma URL, or the string itself. Branch URLs give the branch's key."""
    m = re.search(r'figma\.com/(?:design|file|proto|board|slides)/([A-Za-z0-9]+)([^?#]*)', s or '')
    if not m: return (s or '').strip()
    b = re.search(r'/branch/([A-Za-z0-9]+)', m.group(2))
    return b.group(1) if b else m.group(1)

def find_config(start=None):
    d = os.path.abspath(start or os.getcwd())
    while True:
        p = os.path.join(d, '.figma-bridge.json')
        if os.path.isfile(p): return p
        if os.path.dirname(d) == d: return None
        d = os.path.dirname(d)

def resolve(file=None, key=None, client=None):
    """The target {name, key} and the chat's name, from the arguments, the environment, or .figma-bridge.json."""
    cfg, cfg_path = {}, find_config()
    if cfg_path:
        try:
            with open(cfg_path) as fh: cfg = json.load(fh)
        except (OSError, ValueError) as e: raise BridgeError(f'cannot read {cfg_path}: {e}')
    if file and file.startswith(('http://', 'https://')): file, key = None, file
    if not file and not key:
        file, key = os.environ.get('FIGMA_BRIDGE_FILE'), os.environ.get('FIGMA_BRIDGE_KEY')
    if not file and not key:
        file, key = cfg.get('file'), cfg.get('key')
    if not file and not key:
        raise BridgeError('no target file: pass --file "FILE NAME" (or --key URL), set FIGMA_BRIDGE_FILE, '
                          'or put {"file": "FILE NAME"} in .figma-bridge.json in the project folder')
    target = {}
    if file: target['name'] = file
    if key: target['key'] = key_from(key)
    client = (client or os.environ.get('FIGMA_BRIDGE_CLIENT') or cfg.get('client')
              or os.path.basename(os.path.dirname(cfg_path) if cfg_path else os.getcwd()))
    return target, client


# ---------------- images back (unchanged guard from v1.0.1) ----------------

def allowed(path, files=(), roots=()):
    """True when path is one of `files`, or an image path inside one of `roots`.
    Symlinks are resolved first, and a path that is itself a symlink is never written through."""
    if not isinstance(path, str) or not path or os.path.islink(path): return False
    real = os.path.realpath(path)
    if any(real == os.path.realpath(f) for f in files): return True
    if not real.lower().endswith(IMAGE_EXT): return False
    return any(real.startswith(os.path.realpath(r).rstrip(os.sep) + os.sep) for r in roots)

def write_images(res, files=(), roots=()):
    """Writes res['pngs'] where allowed, and fills res['written'] and res['refused']."""
    for path, b64 in res.pop('pngs').items():
        try: data = base64.b64decode(b64, validate=True) if isinstance(b64, str) else None
        except binascii.Error: data = None
        if data is None or not allowed(path, files, roots):
            res.setdefault('refused', []).append(path); continue
        try:
            with open(path, 'wb') as fh: fh.write(data)
        except OSError as e:
            res.setdefault('refused', []).append(path); res.setdefault('write_errors', {})[path] = str(e); continue
        res.setdefault('written', []).append(path)
    return res


# ---------------- a job ----------------

def call(code, timeout=600, files=(), roots=None, file=None, key=None, client=None, wait_open=30, attach=None):
    """Runs code in the target file's plugin window and returns {'ok': True, 'result': ...} or
    {'ok': False, 'error': ...}, plus 'job' and 'state'. `files` and `roots` say where returned images
    may be written (default: under the working folder); `attach` maps names to local files for bridge.file()."""
    if roots is None: roots = (os.getcwd(),)
    jid, sent = secrets.token_hex(5), False
    try:
        target, client = resolve(file, key, client)
        payload = {}
        for name, path in (attach or {}).items():
            try:
                with open(path, 'rb') as fh: payload[name] = base64.b64encode(fh.read()).decode()
            except OSError as e: raise BridgeError(f'cannot attach {name}: {e}')
        pid = ensure_helper()['pid']
        sent = True
        try:
            st, r = _req('POST', '/enqueue', {'id': jid, 'code': code, 'file': target, 'client': client, 'timeout': timeout,
                                              'wait_open': wait_open, 'files': payload}, timeout=120)
        except (urllib.error.URLError, OSError) as e:
            st, r = _lost_enqueue(jid, pid, e)
        if st != 200: raise BridgeError(((r or {}).get('error') or f'the helper refused the job ({st})') + ' Not run.')
        if r.get('ambiguous'): note(r['ambiguous'])
        elif r.get('paused'):
            note(f'"{target.get("name") or target.get("key")}" is paused in Figma; waiting up to {round(wait_open)} s for Resume')
        elif not r.get('open'):
            note(f'"{target.get("name") or target.get("key")}" is not open with the bridge yet; waiting up to '
                 f'{round(wait_open)} s. Open files: {", ".join(r.get("files") or []) or "none"}')
        res = _wait(jid)
    except BridgeError as e:
        never = not sent or str(e).endswith('Not run.')
        return {'ok': False, 'error': str(e), 'job': jid if sent else None, 'state': 'not run' if never else 'unknown'}
    except KeyboardInterrupt:
        if sent: cancel(jid)
        raise
    except Exception as e:   # never a traceback instead of an answer
        msg = f'figrun failed: {e!r}.' + (f' Job {jid} may or may not have run: check the file before running it again.' if sent else ' Not run.')
        return {'ok': False, 'error': msg, 'job': jid if sent else None, 'state': 'unknown' if sent else 'not run'}
    out = res.get('result')
    if res.get('ok') and isinstance(out, dict) and isinstance(out.get('pngs'), dict):
        write_images(out, files, roots)
    return res

def _lost_enqueue(jid, pid, err):
    """The reply to /enqueue never came. Ask the same helper whether the job arrived."""
    time.sleep(0.5)
    try:
        st, r = _req('GET', f'/result?id={jid}&wait=0', timeout=10)
        if st == 200: return 200, dict(r, id=jid, open=True)
        if st == 404 and (ping() or {}).get('pid') == pid:
            raise BridgeError(f'could not queue the job ({err}). Not run.')   # same helper, never heard of it
    except (urllib.error.URLError, OSError): pass
    raise BridgeError(f'lost the helper while queuing job {jid} ({err}). It may or may not have run: '
                      'check the file before running it again.')

# After a helper restart, a window still running our job checks back in at its next heartbeat:
# 5 s in a visible tab, up to a minute in a hidden one.
REJOIN = float(os.environ.get('FIGMA_BRIDGE_REJOIN', 75))

def _wait(jid):
    lost, unknown, said = None, None, time.time()
    while True:
        try:
            st, r = _req('GET', f'/result?id={jid}&wait=20', timeout=40)
            lost = None
        except (urllib.error.URLError, OSError, socket.timeout):
            lost = lost or time.time()
            if time.time() - lost > 3:
                try: ensure_helper()   # it died and nobody restarted it: start it, so the job can be picked back up
                except BridgeError: pass
            if time.time() - lost > 30:
                raise BridgeError(f'lost the helper while job {jid} was in flight. It may or may not have run: '
                                  'check the file before running it again.')
            time.sleep(1); continue
        if st == 404:   # the helper restarted: give a window still running the job time to check back in
            unknown = unknown or time.time()
            if time.time() - unknown > REJOIN:
                raise BridgeError(f'the helper restarted and job {jid} did not come back. It may or may not have run: '
                                  'check the file before running it again.')
            time.sleep(1); continue
        unknown = None
        if st != 200 or not isinstance(r, dict):
            raise BridgeError(f'the helper answered {st} while waiting for job {jid}')
        if r.get('state') in TERMINAL: return r
        if time.time() - said > 30:
            said = time.time()
            if r.get('state') == 'queued':
                note(f'job {jid} waiting {r.get("waited_s")} s, {r.get("ahead", 0)} ahead of it'
                     + ('' if r.get('open') else ', file not open yet'))
            else:
                note(f'job {jid} running {r.get("running_s")} s')

def cancel(jid):
    try:
        st, r = _req('POST', '/cancel', {'id': jid}, timeout=5)
        note(f'job {jid} cancelled' if (r or {}).get('cancelled') else
             f'job {jid} is {(r or {}).get("state", "unknown")} in Figma and cannot be cancelled; it will finish')
    except (urllib.error.URLError, OSError):
        note(f'could not reach the helper to cancel job {jid}')

def shot_code(nid, out, width):
    return (f"const n = await figma.getNodeByIdAsync({json.dumps(nid)}); if (!n) throw new Error('no node ' + {json.dumps(nid)});\n"
            f"const b = await n.exportAsync({{format: 'PNG', constraint: {{type: 'WIDTH', value: {int(width)}}}}});\n"
            f"return {{pngs: {{{json.dumps(out)}: figma.base64Encode(b)}}, name: n.name}};")


# ---------------- the command line ----------------

def print_status(s):
    up = s['up_s']
    print(f"pitch.dog Figma Bridge {s['version']} · port {s['port']} · pid {s['pid']} · up {up // 3600}h {up % 3600 // 60}m")
    print(f"Open files ({len(s['windows'])}):" if s['windows'] else 'Open files: none. In Figma: Plugins → Development → pitch.dog Figma Bridge')
    for w in s['windows']:
        r = w['running']
        doing = ('PAUSED' if w['paused'] else 'idle') if not r else (
            f"{'STUCK on' if r['stuck'] else 'running'} job {r['job']} from {r['client']} for {r['s']} s"
            + (f", last beat {r['beat_s']} s ago" if r['beat_s'] and r['beat_s'] > 15 else ''))
        print(f"  {w['file']}{' · key ' + w['key'] if w['key'] else ''} · {doing} · {w['done']} done · seen {w['seen_s']} s ago")
    if s['queued']:
        print(f"Queued ({len(s['queued'])}):")
        for q in s['queued']: print(f"  {q['job']} → {q['file']} · from {q['client']} · waiting {q['waited_s']} s")
    if s['recent']:
        print('Recent:')
        for j in s['recent']:
            what = 'ok' if j['ok'] else (j['state'] if j['state'] != 'done' else 'threw')
            print(f"  {j['job']} {what:<9} {j['file']} · {j['client']}"
                  + (f" · {j['ms']} ms" if j['ms'] is not None else '') + f" · {j['ago_s']} s ago"
                  + (f"\n      {j['error']}" if j['error'] else ''))

def dumps(obj):
    """Readable JSON, falling back to escapes when the text holds half an emoji (a lone surrogate)."""
    text = json.dumps(obj, ensure_ascii=False)
    try: text.encode('utf-8'); return text
    except UnicodeEncodeError: return json.dumps(obj, ensure_ascii=True)

def emit(res, out_path=None):
    text = dumps(res)
    if not out_path and len(text) > PRINT_LIMIT:
        out_path = os.path.join(tempfile.gettempdir(), 'figma-bridge', f"{res.get('job') or int(time.time())}.json")
    if out_path:
        try:
            os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
            with open(out_path, 'w', encoding='utf-8') as fh: fh.write(text)
        except OSError as e:   # never lose a result to a bad --out: print it whole instead
            note(f'could not save to {out_path} ({e}); printing the whole result instead')
            print(text); return
        small = {k: res.get(k) for k in ('ok', 'job', 'state', 'error') if res.get(k) is not None}
        print(dumps(dict(small, saved=out_path, chars=len(text))))
    else:
        print(text)

def main(argv=None):
    ap = argparse.ArgumentParser(prog='figrun.py', description='Run a Figma plugin-API script through the pitch.dog Figma Bridge.')
    ap.add_argument('script', nargs='?', help='a .js file, or - for stdin')
    ap.add_argument('-e', dest='code', help='the script itself')
    ap.add_argument('--file', help='the exact Figma file name')
    ap.add_argument('--key', help='the file key, or the file URL')
    ap.add_argument('--as', dest='client', help="this chat's name, shown in Figma and --status")
    ap.add_argument('--timeout', type=float, default=600, help='seconds the script may run (default 600)')
    ap.add_argument('--wait-open', type=float, default=30, help='seconds to wait for the file to open the plugin (default 30)')
    ap.add_argument('--attach', action='append', default=[], metavar='NAME=PATH', help='a local file for bridge.file(NAME)')
    ap.add_argument('--into', action='append', default=[], metavar='DIR', help='also let returned images land under DIR')
    ap.add_argument('--out', help='save the result to this file instead of printing it')
    ap.add_argument('--shot', nargs='+', metavar='ARG', help='NODE_ID OUT [WIDTH]: export a node as PNG')
    ap.add_argument('--status', action='store_true'); ap.add_argument('--json', action='store_true')
    ap.add_argument('--cancel', metavar='JOB')
    ap.add_argument('--start', action='store_true'); ap.add_argument('--stop', action='store_true')
    ap.add_argument('--restart', action='store_true'); ap.add_argument('--force', action='store_true')
    a = ap.parse_args(argv)
    for stream in (sys.stdout, sys.stderr):   # half an emoji in a file name must not crash the printing
        try: stream.reconfigure(errors='backslashreplace')
        except (AttributeError, ValueError): pass
    try:
        if a.status:
            if not ping(): print('The helper is not running. Any job starts it, or: figrun.py --start'); return 2
            st, s = _req('GET', '/status')
            if st != 200: raise BridgeError(f'status refused ({st}): is state/token readable?')
            print(json.dumps(s, ensure_ascii=False, indent=1)) if a.json else print_status(s); return 0
        if a.cancel: cancel(a.cancel); return 0
        if a.stop or a.restart:
            if ping():
                st, r = _req('POST', '/stop', {'force': a.force})
                if st == 409:
                    print(f"Not stopped: {r['error']} ({', '.join(r['jobs'])}). --force stops it anyway; their chats get an error.")
                    return 2
                for _ in range(50):
                    if not ping(): break
                    time.sleep(0.1)
            if a.stop: print('stopped'); return 0
        if a.start or a.restart:
            start_helper(); print(f"running: pid {ping()['pid']} on port {PORT}"); return 0
        if a.shot:
            if len(a.shot) not in (2, 3): ap.error('--shot NODE_ID OUT [WIDTH]')
            out = os.path.abspath(a.shot[1])
            res = call(shot_code(a.shot[0], out, a.shot[2] if len(a.shot) > 2 else 1600), timeout=a.timeout,
                       files=(out,), roots=(), file=a.file, key=a.key, client=a.client, wait_open=a.wait_open)
        else:
            try:
                if a.code is not None: code = a.code
                elif a.script in (None, '-'): code = sys.stdin.read()
                else:
                    with open(a.script, encoding='utf-8') as fh: code = fh.read()
            except (OSError, UnicodeDecodeError) as e:
                emit({'ok': False, 'error': f'cannot read the script: {e}. Not run.', 'state': 'not run'}); return 3
            attach = {}
            for item in a.attach:
                if '=' not in item: ap.error('--attach NAME=PATH')
                n, p = item.split('=', 1); attach[n] = os.path.expanduser(p)
            res = call(code, timeout=a.timeout, roots=tuple([os.getcwd()] + a.into), file=a.file, key=a.key,
                       client=a.client, wait_open=a.wait_open, attach=attach)
    except BridgeError as e:
        res = {'ok': False, 'error': str(e), 'state': 'not run'}
    emit(res, a.out)
    if res.get('ok'): return 0
    return 1 if res.get('state') == 'done' else 2

if __name__ == '__main__':
    sys.exit(main())
