#!/usr/bin/env python3
"""Put a local image into a Figma node through the pitch.dog Figma Bridge.

  figimg.py --file "FILE NAME" NODE_ID /path/image.png [--mode FILL|FIT|CROP] [--cx 0.5 --cy 0.4 --zoom 1.0]
            [--name "Image · R04-02"] [--resize-to-image WIDTH]

- Opaque images go as high-quality JPEG (smaller), images with transparency as PNG. Needs ImageMagick (magick).
- The image travels as an attachment, not pasted into the script.
- If the node already has an IMAGE fill, that paint is replaced and keeps its filters, opacity and blend;
  otherwise the image becomes the node's only fill.
- CROP centres on (cx, cy) in image space (0-1) with optional zoom, keeping the node's size.
- --resize-to-image W resizes the node to width W at the image's aspect ratio (for cut-outs).
--file, --key and --as work as in figrun.py. Prints figrun's JSON; exits like figrun.
"""
import argparse, json, os, subprocess, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from figrun import call, emit

ap = argparse.ArgumentParser()
ap.add_argument('node'); ap.add_argument('path')
ap.add_argument('--file'); ap.add_argument('--key'); ap.add_argument('--as', dest='client')
ap.add_argument('--mode', default=None); ap.add_argument('--cx', type=float, default=0.5); ap.add_argument('--cy', type=float, default=0.5)
ap.add_argument('--zoom', type=float, default=1.0); ap.add_argument('--name', default=None); ap.add_argument('--resize-to-image', type=float, default=None)
a = ap.parse_args()

def identify(p):
    o = subprocess.run(['magick', 'identify', '-format', '%w %h %[opaque]', p + '[0]'], capture_output=True, text=True, check=True).stdout.split()
    return int(o[0]), int(o[1]), o[2] == 'True'

w, h, opaque = identify(a.path)
src = a.path
if opaque:
    src = tempfile.NamedTemporaryFile(suffix='.jpg', delete=False).name
    subprocess.run(['magick', a.path + '[0]', '-resize', '2600x2600>', '-quality', '90', src], check=True)
    w, h, _ = identify(src)

code = f"""
const node = await figma.getNodeByIdAsync({json.dumps(a.node)});
if (!node) throw new Error('no node ' + {json.dumps(a.node)});
let pg = node; while (pg && pg.type !== 'PAGE') pg = pg.parent;
if (pg && figma.currentPage !== pg) await figma.setCurrentPageAsync(pg);
const img = bridge.image('img');
const iw = {w}, ih = {h};
let mode = {json.dumps(a.mode)};
const existing = (node.fills && node.fills !== figma.mixed) ? node.fills.find(p => p.type === 'IMAGE') : null;
if (!mode) mode = existing ? existing.scaleMode : 'FILL';
if ({json.dumps(a.resize_to_image)}) {{ const W = {json.dumps(a.resize_to_image)}; node.resize(W, Math.round(W * ih / iw)); }}
let paint = {{type: 'IMAGE', scaleMode: mode, imageHash: img.hash}};
// keep the old paint's colour treatment (filters such as mono/duotone/exposure), opacity and blend
if (existing) {{ for (const k of ['filters', 'opacity', 'blendMode', 'visible', 'rotation']) if (existing[k] !== undefined) paint[k] = existing[k]; }}
if (mode === 'CROP') {{
  const W = node.width, H = node.height, ar = W / H, iar = iw / ih, zoom = {a.zoom};
  let hn = 1 / zoom, wn = hn * ar / iar; if (wn > 1) {{ wn = 1 / zoom; hn = wn * iar / ar; }}
  const x = Math.max(0, Math.min(1 - wn, {a.cx} - wn / 2)), y = Math.max(0, Math.min(1 - hn, {a.cy} - hn / 2));
  paint.imageTransform = [[wn, 0, x], [0, hn, y]];
}}
if (existing) node.fills = node.fills.map(p => p.type === 'IMAGE' ? paint : p);
else node.fills = [paint];
{('node.name = ' + json.dumps(a.name) + ';') if a.name else ''}
return {{hash: img.hash, node: node.id, name: node.name, mode, size: [Math.round(node.width), Math.round(node.height)], img: [iw, ih]}};
"""
res = call(code, file=a.file, key=a.key, client=a.client, attach={'img': src})
if src != a.path: os.unlink(src)
emit(res)
sys.exit(0 if res.get('ok') else 1 if res.get('state') == 'done' else 2)
