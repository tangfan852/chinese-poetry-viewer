import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DB_PATH = path.join(ROOT_DIR, 'data', 'poetry.db');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const OPENCC_ESM_DIR = path.join(ROOT_DIR, 'node_modules', 'opencc-js', 'dist', 'esm');

const ANDROID_MAIN = path.join(ROOT_DIR, 'android', 'app', 'src', 'main');
const ASSETS_DB_DIR = path.join(ANDROID_MAIN, 'assets', 'db');
const ASSETS_WWW_DIR = path.join(ANDROID_MAIN, 'assets', 'www');
const ASSETS_VENDOR_DIR = path.join(ASSETS_WWW_DIR, 'vendor');
const MIPMAP_XHDPI_DIR = path.join(ANDROID_MAIN, 'res', 'mipmap-xhdpi');

const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB per .gzpart slice

if (!fs.existsSync(DB_PATH)) {
  console.error(`Missing ${DB_PATH}. Run "npm run build-db" first.`);
  process.exit(1);
}

// 1. Clean & prepare target asset folders
fs.rmSync(ASSETS_DB_DIR, { recursive: true, force: true });
fs.rmSync(ASSETS_WWW_DIR, { recursive: true, force: true });
fs.mkdirSync(ASSETS_DB_DIR, { recursive: true });
fs.mkdirSync(ASSETS_VENDOR_DIR, { recursive: true });
fs.mkdirSync(MIPMAP_XHDPI_DIR, { recursive: true });

// 2. Copy web UI files and OpenCC standalone browser modules
for (const file of ['index.html', 'styles.css', 'app.js', 'rare-pinyin.js']) {
  fs.copyFileSync(path.join(PUBLIC_DIR, file), path.join(ASSETS_WWW_DIR, file));
}
for (const file of ['t2cn.js', 'cn2t.js']) {
  const src = path.join(OPENCC_ESM_DIR, file);
  if (!fs.existsSync(src)) {
    console.error(`Missing OpenCC browser bundle: ${src}`);
    process.exit(1);
  }
  fs.copyFileSync(src, path.join(ASSETS_VENDOR_DIR, file));
}
console.log('Copied Web UI and OpenCC browser modules to assets/www/');

// 3. Generate 96x96 fallback launcher PNG icon (cinnabar seal style) for API 24-25
function createCrc32Table() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}
const CRC_TABLE = createCrc32Table();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, crcInput, crcBuf]);
}

function generateSealPng(size = 96) {
  const rawRows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0; // Filter type 0
    for (let x = 0; x < size; x++) {
      const off = 1 + x * 4;
      const inOuter = x >= 4 && x < size - 4 && y >= 4 && y < size - 4;
      const onBorder =
        x >= 12 &&
        x < size - 12 &&
        y >= 12 &&
        y < size - 12 &&
        (x < 15 || x >= size - 15 || y < 15 || y >= size - 15);
      // Simple traditional inner book/scroll emblem bars
      const inGlyph =
        (y >= 30 && y < 35 && x >= 28 && x < 68) ||
        (y >= 45 && y < 50 && x >= 24 && x < 72) ||
        (y >= 60 && y < 65 && x >= 30 && x < 66) ||
        (x >= 45 && x < 51 && y >= 24 && y < 72);

      if (!inOuter) {
        row[off] = 0;
        row[off + 1] = 0;
        row[off + 2] = 0;
        row[off + 3] = 0;
      } else if (onBorder || inGlyph) {
        // Warm ivory #FCF9F2
        row[off] = 0xfc;
        row[off + 1] = 0xf9;
        row[off + 2] = 0xf2;
        row[off + 3] = 0xff;
      } else {
        // Cinnabar red #9E2A2B
        row[off] = 0x9e;
        row[off + 1] = 0x2a;
        row[off + 2] = 0x2b;
        row[off + 3] = 0xff;
      }
    }
    rawRows.push(row);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(Buffer.concat(rawRows), { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const iconPath = path.join(MIPMAP_XHDPI_DIR, 'ic_launcher.png');
if (!fs.existsSync(iconPath)) {
  fs.writeFileSync(iconPath, generateSealPng(96));
  console.log('Generated fallback launcher icon:', iconPath);
}

// 4. Stream poetry.db -> Gzip -> 16 MB .gzpart slices
const totalBytes = fs.statSync(DB_PATH).size;
console.log(`Compressing and slicing ${DB_PATH} (${(totalBytes / 1024 / 1024).toFixed(1)} MB)...`);

const parts = [];
let partIndex = 0;
let currentFd = null;
let currentBytes = 0;
let compressedBytes = 0;

function openNextPart() {
  if (currentFd !== null) {
    fs.closeSync(currentFd);
  }
  const name = `part_${String(partIndex).padStart(2, '0')}.gzpart`;
  parts.push(name);
  partIndex += 1;
  currentBytes = 0;
  currentFd = fs.openSync(path.join(ASSETS_DB_DIR, name), 'w');
}

const chunkWriter = new Writable({
  write(chunk, _enc, cb) {
    try {
      let offset = 0;
      while (offset < chunk.length) {
        if (currentFd === null || currentBytes >= CHUNK_SIZE) {
          openNextPart();
        }
        const remaining = CHUNK_SIZE - currentBytes;
        const sliceLen = Math.min(remaining, chunk.length - offset);
        fs.writeSync(currentFd, chunk, offset, sliceLen);
        offset += sliceLen;
        currentBytes += sliceLen;
        compressedBytes += sliceLen;
      }
      cb();
    } catch (err) {
      cb(err);
    }
  },
  final(cb) {
    try {
      if (currentFd !== null) {
        fs.closeSync(currentFd);
        currentFd = null;
      }
      cb();
    } catch (err) {
      cb(err);
    }
  },
});

const t0 = Date.now();
await pipeline(
  fs.createReadStream(DB_PATH, { highWaterMark: 256 * 1024 }),
  zlib.createGzip({ level: 6 }),
  chunkWriter
);

const manifest = {
  version: 1,
  totalBytes,
  compressedBytes,
  parts,
};

fs.writeFileSync(path.join(ASSETS_DB_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
const sec = ((Date.now() - t0) / 1000).toFixed(1);
console.log(
  `Packed ${parts.length} chunks (${(compressedBytes / 1024 / 1024).toFixed(1)} MB compressed) in ${sec}s.`
);
