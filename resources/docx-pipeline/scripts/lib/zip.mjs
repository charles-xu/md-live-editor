// scripts/lib/zip.mjs —— 极简 ZIP 读写（无第三方依赖），用于直接改 docx 里的 XML 部件。
// docx 本质是 OPC zip 包；只读写需要的部件即可，避免依赖 unzip / PowerShell。
import zlib from 'node:zlib';
import fs from 'node:fs';

const CRC = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};

/** 读取 zip -> Map<部件路径, Buffer(已解压)> */
export function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i > buf.length - 66000; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 文件（未找到 EOCD）');
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = new Map();
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const usize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const lho = buf.readUInt32LE(off + 42);
    const name = buf.slice(off + 46, off + 46 + nameLen).toString('utf8');
    const lExtra = buf.readUInt16LE(lho + 28); // 本地头 extra 字段长度在偏移 28（不是 6）
    const lNameLen = buf.readUInt16LE(lho + 26);
    const start = lho + 30 + lNameLen + lExtra;
    const raw = buf.slice(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`不支持的压缩方法 ${method}（部件 ${name}）`);
    out.set(name, Buffer.from(data.length > usize ? data.slice(0, usize) : data));
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** 写入 zip：entries = [{name, data}]；[Content_Types].xml 排在首位 */
export function writeZip(entries) {
  const list = [...entries].sort((a, b) =>
    a.name === '[Content_Types].xml' ? -1 : b.name === '[Content_Types].xml' ? 1 : 0);
  const locals = [];
  const centrals = [];
  let offset = 0;
  const dosTime = 6 << 11;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const e of list) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const comp = zlib.deflateRawSync(data, { level: 6 });
    const store = comp.length >= data.length;
    const body = store ? data : comp;
    const method = store ? 0 : 8;
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    locals.push(lh, name, body);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(body.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(list.length, 8);
  eocd.writeUInt16LE(list.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

/** 读 docx -> 改部件 -> 写新 docx。patcher(parts) 返回 { 部件路径: string|Buffer|null }，null 表示删除 */
export function transformZip(srcPath, dstPath, patcher) {
  const parts = readZip(fs.readFileSync(srcPath));
  const edits = patcher(parts) || {};
  for (const [name, val] of Object.entries(edits)) {
    if (val === null) parts.delete(name);
    else parts.set(name, Buffer.isBuffer(val) ? val : Buffer.from(val, 'utf8'));
  }
  const buf = writeZip([...parts].map(([name, data]) => ({ name, data })));
  if (dstPath) fs.writeFileSync(dstPath, buf);
  return buf;
}

export const text = (parts, name) => (parts.has(name) ? parts.get(name).toString('utf8') : null);
