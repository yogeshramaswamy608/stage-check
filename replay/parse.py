# Print each error event's top frame and debug_meta images from captured envelopes
import json, sys, glob
for f in sorted(glob.glob(sys.argv[1] + '/*.envelope')):
    lines = open(f, 'rb').read().split(b'\n'); i = 1
    while i < len(lines):
        try: h = json.loads(lines[i])
        except Exception: i += 1; continue
        payload = lines[i+1] if i+1 < len(lines) else b''; i += 2
        if h.get('type') != 'event': continue
        ev = json.loads(payload)
        for ex in ev.get('exception', {}).get('values', []):
            fr = ex.get('stacktrace', {}).get('frames', [])
            print('EXC', ex.get('type'), ex.get('value'))
            for x in fr[-2:]: print('  frame', x.get('filename'), x.get('lineno'), x.get('colno'), x.get('function'))
        print('  debug_meta', json.dumps(ev.get('debug_meta', {}).get('images', [])))
