#!/usr/bin/env python3
"""A randomized soak: misbehaving windows, busy chats and a helper crash, checked against what really ran.

  python3 tests/soak_bridge.py [SECONDS]      # default 60

The fake windows record every job they actually start (the ground truth). Then every promise the
bridge made to a chat is checked against it:
  - a job runs at most once, and only in a window whose file matches what the chat asked for;
  - one file never runs two jobs at once (two windows of one file included);
  - "ok" means it ran exactly once and the answer is the one the job asked for;
  - an error ending "Not run." means it never ran;
  - "may have partly run" / "may or may not have run" means at most once;
  - every call returns.
Windows randomly stall before acknowledging, close mid-job, pause, and reopen; the helper is killed
(SIGKILL) and restarted once, halfway.
"""
import json, os, random, secrets, signal, sys, threading, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_bridge as tb   # sets up the temporary helper's environment and imports figrun

figrun, req = tb.figrun, tb.req
DURATION = float(sys.argv[1]) if len(sys.argv) > 1 else 60
RUNS, RUNS_LOCK = [], threading.Lock()      # (job, session, name, key, start, end, wanted)
PROBLEMS = []
WINDOWS = []

def problem(msg):
    PROBLEMS.append(msg); print('PROBLEM ' + msg, flush=True)

def matches(want, name, key):
    if want.get('key') and key: return want['key'] == key
    return bool(want.get('name')) and want['name'] == name


class Win(threading.Thread):
    def __init__(self, name, key, chaos=True):
        super().__init__(daemon=True)
        self.name, self.key, self.chaos = name, key, chaos
        self.session, self.paused, self.stopped = secrets.token_hex(12), False, False
        WINDOWS.append(self); self.start()

    def post(self, path, body, timeout=10):
        return req('POST', f'{path}?s={tb.SECRET}', dict(body, session=self.session), {'Origin': 'null'}, timeout)

    def run(self):
        while not self.stopped:
            try: st, r, _ = self.post('/plugin/poll', {'file': {'name': self.name, 'key': self.key}, 'version': tb.VERSION,
                                                        'paused': self.paused, 'hold': 1})
            except OSError: time.sleep(0.2); continue
            if st != 200: time.sleep(0.2); continue
            if r.get('job'):
                try: self.handle(r['job'])
                except OSError: time.sleep(0.2)

    def handle(self, job):
        roll = random.random() if self.chaos else 1
        if roll < 0.05: time.sleep(1.6)                  # stalls past the acknowledgement deadline
        st, a, _ = self.post('/plugin/ack', {'id': job['id']})
        if not a.get('go'): return
        spec, t0 = json.loads(job['code']), time.time()
        rec = [job['id'], self.session, self.name, self.key, t0, None, spec['want']]
        with RUNS_LOCK: RUNS.append(rec)
        if not matches(spec['want'], self.name, self.key):
            problem(f'job {job["id"]} wanted {spec["want"]} but ran in {self.name}/{self.key}')
        if 0.05 <= roll < 0.08:                          # the window closes mid-job; Kay reopens it
            self.stopped = True; rec[5] = time.time()
            threading.Timer(random.uniform(0.3, 1.0), lambda: Win(self.name, self.key, self.chaos)).start()
            return
        end = t0 + spec['sleep']
        while time.time() < end:
            time.sleep(min(0.4, max(0, end - time.time())))
            try: self.post('/plugin/beat', {'id': job['id'], 'file': {'name': self.name, 'key': self.key}})
            except OSError: pass
        rec[5] = time.time()
        out = {'ok': True, 'result': {'ret': spec['ret'], 'file': self.name, 'key': self.key}}
        for _ in range(20):
            try: self.post('/plugin/result', {'id': job['id'], 'out': out, 'file': {'name': self.name, 'key': self.key}}); break
            except OSError: time.sleep(0.25)


TARGETS = [({'name': 'F1'}, 'ok'), ({'key': 'k1'}, 'ok'), ({'name': 'F2'}, 'ok'), ({'name': 'F3'}, 'ok'),
           ({'name': 'Stale', 'key': 'k2'}, 'ok'), ({'name': 'Dup'}, 'ambiguous'), ({'key': 'd2'}, 'ok'),
           ({'name': 'Nowhere'}, 'not open')]
CALLS = []   # (want, kind, ret, result, seconds)

def chat(n, stop_at):
    while time.time() < stop_at:
        want, kind = random.choice(TARGETS)
        ret, slow = secrets.token_hex(6), random.random() < 0.06
        spec = {'want': want, 'ret': ret, 'sleep': 1.6 if slow else random.uniform(0, 0.3)}
        t0 = time.time()
        r = figrun.call(json.dumps(spec), file=want.get('name'), key=want.get('key'), client=f'chat {n}',
                        timeout=1 if slow else 30, wait_open=1 if kind == 'not open' else 8)
        CALLS.append((want, kind, ret, r, time.time() - t0))


def main():
    p = tb.start_helper()
    tb.VERSION, tb.SECRET = figrun.ping()['version'], open(os.path.join(tb.HOME, 'state', 'plugin-secret')).read().strip()
    for name, key in (('F1', 'k1'), ('F1', 'k1'), ('F2', 'k2'), ('F3', None), ('Dup', 'd1'), ('Dup', 'd2')):
        Win(name, key)
    stop_at = time.time() + DURATION
    chats = [threading.Thread(target=chat, args=(n, stop_at)) for n in range(6)]
    [t.start() for t in chats]

    def pauser():
        while time.time() < stop_at:
            time.sleep(random.uniform(3, 6))
            ws = [w for w in WINDOWS if w.name == 'F2' and not w.stopped]
            for w in ws: w.paused = True; w.post('/plugin/state', {'paused': True})
            time.sleep(random.uniform(0.3, 1.5))
            for w in ws: w.paused = False; w.post('/plugin/state', {'paused': False})
    threading.Thread(target=pauser, daemon=True).start()

    time.sleep(DURATION / 2)
    crash_at = time.time()
    tb.stop_helper(p, signal.SIGKILL); time.sleep(0.5)
    p = tb.start_helper()
    print(f'helper killed and restarted at {round(crash_at - (stop_at - DURATION))} s', flush=True)

    t_join = time.time()
    for t in chats: t.join(120)
    if any(t.is_alive() for t in chats): problem('a chat call never returned')
    time.sleep(3)
    for w in WINDOWS: w.stopped = True

    # ---- check every promise against the ground truth ----
    runs = {}
    for r in RUNS: runs.setdefault(r[0], []).append(r)
    for jid, rs in runs.items():
        if len(rs) > 1: problem(f'job {jid} ran {len(rs)} times')
    by_file = {}
    for r in RUNS: by_file.setdefault(r[3] or r[2], []).append(r)
    straddle = 0
    for f, rs in by_file.items():
        rs.sort(key=lambda r: r[4])
        for a, b in zip(rs, rs[1:]):
            if a[5] is not None and b[4] < a[5] - 0.01:
                problem(f'{f}: job {b[0]} started while job {a[0]} was still running'
                        + (' (across the crash)' if a[4] < crash_at < a[5] + 2 else ''))
    counts = {}
    for want, kind, ret, r, secs in CALLS:
        jid, err, ran = r.get('job'), r.get('error') or '', runs.get(r.get('job'), [])
        if r.get('ok'):
            cat = 'ok'
            if kind != 'ok': problem(f'{want} should have been refused ({kind}) but ran')
            if len(ran) != 1: problem(f'job {jid} reported ok but ran {len(ran)} times')
            elif r['result']['ret'] != ret: problem(f'job {jid} answered {r["result"]["ret"]}, wanted {ret}')
        elif err.endswith('Not run.'):
            cat = 'not run: ' + (r.get('state') or '?')
            if ran: problem(f'job {jid} said "Not run." but ran ({err[:80]})')
            if kind == 'ambiguous' and 'match' not in err: problem(f'ambiguous {want} failed for another reason: {err[:80]}')
            if kind == 'not open' and 'not open' not in err: problem(f'{want} failed for another reason: {err[:80]}')
        elif 'may or may not have run' in err or 'partly run' in err or 'may still be running' in err:
            cat = 'uncertain: ' + ('timed out' if 'timed out' in err else 'quiet' if 'quiet' in err else 'helper restart')
            if len(ran) > 1: problem(f'job {jid} uncertain but ran {len(ran)} times')
        else:
            cat = 'other'; problem(f'unexpected result for {want}: {json.dumps(r)[:200]}')
        if kind in ('ambiguous', 'not open') and ran: problem(f'job {jid} for {want} ran')
        counts[cat] = counts.get(cat, 0) + 1
    slowest = max((c[4] for c in CALLS), default=0)
    print(f'\n{len(CALLS)} calls, {len(RUNS)} runs, slowest call {slowest:.1f} s')
    for k in sorted(counts): print(f'  {counts[k]:4d}  {k}')
    try: figrun._req('POST', '/stop', {'force': True}, timeout=3)
    except Exception: pass
    if p.poll() is None: tb.stop_helper(p)
    print(f'\n{len(PROBLEMS)} problems' if PROBLEMS else '\nno problems: every promise held')
    sys.exit(1 if PROBLEMS else 0)

if __name__ == '__main__':
    main()
