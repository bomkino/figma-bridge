// Reads what an agent needs to frame motion media from the file itself: kind, format, size and duration.
// No ffmpeg. MP4 and MOV boxes, WebM EBML, and GIF, WebP, PNG and JPEG headers. Large files are read by seeking.
import fs from 'node:fs';
import path from 'node:path';

export const mediaLimit = 100 * 1024 * 1024;
export const mediaExtensions = new Set(['.mp4', '.m4v', '.mov', '.webm', '.gif', '.png', '.jpg', '.jpeg', '.webp']);

function bufferReader(buf) {
  return {size:buf.length, read:(at, length) => buf.subarray(at, Math.min(buf.length, at + length))};
}
function fileReader(fd, size) {
  return {size, read(at, length) {
    const out = Buffer.alloc(Math.max(0, Math.min(length, size - at)));
    if (out.length) fs.readSync(fd, out, 0, out.length, at);
    return out;
  }};
}

// ISO base media (MP4, MOV, M4V). The moov box may sit after the media data, so walk top-level boxes by size.
function boxesIn(buf, start, end, visit) {
  let p = start;
  while (p + 8 <= end) {
    let size = buf.readUInt32BE(p), header = 8;
    const type = buf.toString('latin1', p + 4, p + 8);
    if (size === 1) {if (p + 16 > end) return;size = Number(buf.readBigUInt64BE(p + 8));header = 16;}
    else if (size === 0) size = end - p;
    if (size < header) return;
    if (visit(type, p + header, Math.min(end, p + size)) === false) return;
    p += size;
  }
}
function isoMedia(reader) {
  let moov = null, brand = '', at = 0;
  while (at + 8 <= reader.size && !moov) {
    const head = reader.read(at, 16);
    if (head.length < 8) break;
    let size = head.readUInt32BE(0), header = 8;
    const type = head.toString('latin1', 4, 8);
    if (size === 1) {size = Number(head.readBigUInt64BE(8));header = 16;}
    else if (size === 0) size = reader.size - at;
    if (size < header) break;
    if (type === 'ftyp') brand = reader.read(at + header, 4).toString('latin1');
    if (type === 'moov') {
      if (size > 64 * 1024 * 1024) throw Error('The movie header is too large to read');
      moov = reader.read(at + header, size - header);
    }
    at += size;
  }
  if (!moov) return null;
  const info = {kind:'video', format:brand.trim() === 'qt' ? 'mov' : 'mp4'};
  boxesIn(moov, 0, moov.length, (type, s, e) => {
    if (type === 'mvhd') {
      const v = moov[s];
      const scale = moov.readUInt32BE(s + (v ? 20 : 12)), length = v ? Number(moov.readBigUInt64BE(s + 24)) : moov.readUInt32BE(s + 16);
      if (scale) info.duration = Math.round(length / scale * 1000) / 1000;
    }
    if (type === 'trak' && !info.width) boxesIn(moov, s, e, (inner, a) => {
      if (inner !== 'tkhd') return;
      const at = a + (moov[a] ? 88 : 76);
      let width = moov.readUInt32BE(at) / 65536, height = moov.readUInt32BE(at + 4) / 65536;
      const b = moov.readInt32BE(at - 36 + 4) / 65536;
      // Phone footage stores portrait as a rotated landscape track. Report what people see.
      if (Math.abs(Math.abs(b) - 1) < 0.01) [width, height] = [height, width];
      if (width > 0 && height > 0) {info.width = Math.round(width);info.height = Math.round(height);}
    });
  });
  return info;
}

// Matroska and WebM. Track and duration headers come before the clusters, so a bounded read finds them.
function webm(reader) {
  const buf = reader.read(0, 8 * 1024 * 1024);
  const vint = p => {
    const first = buf[p];let length = 1, mask = 0x80;
    while (length <= 8 && !(first & mask)) {mask >>= 1;length++;}
    if (length > 8 || p + length > buf.length) return null;
    let value = first & (mask - 1), unknown = value === mask - 1;
    for (let i = 1; i < length; i++) {value = value * 256 + buf[p + i];if (buf[p + i] !== 0xff) unknown = false;}
    return {length, value, unknown};
  };
  const idAt = p => {
    const first = buf[p];let length = 1, mask = 0x80;
    while (length <= 4 && !(first & mask)) {mask >>= 1;length++;}
    let value = 0;for (let i = 0; i < length; i++) value = value * 256 + buf[p + i];
    return {length, value};
  };
  const uint = (s, e) => {let v = 0;for (let i = s; i < e; i++) v = v * 256 + buf[i];return v;};
  const masters = new Set([0x18538067, 0x1549A966, 0x1654AE6B, 0xAE, 0xE0]);
  const info = {kind:'video', format:'webm'};
  let scale = 1000000, duration, display;
  const walk = (start, end) => {
    let p = start;
    while (p < end && p < buf.length) {
      const id = idAt(p), size = vint(p + id.length);
      if (!size) return;
      const s = p + id.length + size.length, e = size.unknown ? end : Math.min(end, s + size.value);
      if (id.value === 0x1F43B675) return;
      if (masters.has(id.value)) walk(s, e);
      else if (id.value === 0x2AD7B1) scale = uint(s, e);
      else if (id.value === 0x4489) duration = e - s === 4 ? buf.readFloatBE(s) : buf.readDoubleBE(s);
      else if (id.value === 0xB0 && !info.width) info.width = uint(s, e);
      else if (id.value === 0xBA && !info.height) info.height = uint(s, e);
      else if (id.value === 0x54B0) display = {...display, width:uint(s, e)};
      else if (id.value === 0x54BA) display = {...display, height:uint(s, e)};
      p = e;
    }
  };
  walk(0, buf.length);
  if (display?.width && display?.height) {info.width = display.width;info.height = display.height;}
  if (duration) info.duration = Math.round(duration * scale / 1e6) / 1000;
  return info;
}

function jpeg(reader) {
  const buf = reader.read(0, 2 * 1024 * 1024);
  let p = 2;
  while (p + 9 < buf.length) {
    if (buf[p] !== 0xff) {p++;continue;}
    const marker = buf[p + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return {kind:'image', format:'jpg', height:buf.readUInt16BE(p + 5), width:buf.readUInt16BE(p + 7)};
    p += 2 + buf.readUInt16BE(p + 2);
  }
  return {kind:'image', format:'jpg'};
}

function probeReader(reader) {
  const head = reader.read(0, 16);
  if (head.length < 12) throw Error('Unsupported media: the file is empty or truncated');
  const box = head.toString('latin1', 4, 8);
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(box)) {
    const info = isoMedia(reader);
    if (info) return info;
    throw Error('This MP4 or MOV has no movie header. Re-export it with fast start or from your editor.');
  }
  if (head.readUInt32BE(0) === 0x1A45DFA3) return webm(reader);
  if (head.toString('ascii',0,4)==='RIFF' && head.toString('ascii',8,12)==='WEBP') {
    const data=reader.read(20,10), type=head.toString('ascii',12,16);
    let width,height;
    if (type==='VP8X' && data.length===10) {
      if (data[0]&2) throw Error('Animated WebP needs conversion to GIF or video first.');
      width=1+data.readUIntLE(4,3);height=1+data.readUIntLE(7,3);
    } else if (type==='VP8L' && data.length>=5 && data[0]===47) {
      const dims=data.readUInt32LE(1);
      width=1+(dims&16383);height=1+((dims>>>14)&16383);
    } else if (type==='VP8 ' && data.length===10 && data.readUIntLE(3,3)===0x2a019d) {
      width=data.readUInt16LE(6)&16383;height=data.readUInt16LE(8)&16383;
    }
    if (!width || !height) throw Error('Invalid or truncated WebP image');
    return {kind:'image',format:'webp',width,height};
  }
  if (head.toString('latin1', 0, 6) === 'GIF87a' || head.toString('latin1', 0, 6) === 'GIF89a')
    return {kind:'image', format:'gif', width:head.readUInt16LE(6), height:head.readUInt16LE(8)};
  if (head.readUInt32BE(0) === 0x89504E47) {
    const ihdr = reader.read(16, 8);
    return {kind:'image', format:'png', width:ihdr.readUInt32BE(0), height:ihdr.readUInt32BE(4)};
  }
  if (head[0] === 0xff && head[1] === 0xd8) return jpeg(reader);
  throw Error('Unsupported media. Figma takes MP4, MOV and WebM video, and GIF, PNG and JPEG images.');
}

export function probeMedia(bytes) {
  return probeReader(bufferReader(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)));
}
export function probeFile(file) {
  if (!fs.statSync(file).isFile()) throw Error('Choose a regular media file');
  const fd = fs.openSync(file, 'r');
  try {return {...probeReader(fileReader(fd, fs.fstatSync(fd).size)), bytes:fs.fstatSync(fd).size};}
  finally {fs.closeSync(fd);}
}

// The picker for agents: every placeable file in a folder, with what it takes to choose one.
export function listMedia(folder, limit = 1000) {
  const items = [];
  for (const entry of fs.readdirSync(folder, {withFileTypes:true}).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || entry.name.startsWith('.') || !mediaExtensions.has(path.extname(entry.name).toLowerCase())) continue;
    const full = path.join(folder, entry.name);
    try {items.push({path:full, name:entry.name, ...probeFile(full)});}
    catch (error) {items.push({path:full, name:entry.name, error:error.message});}
    if (items.length >= limit) break;
  }
  return items;
}
