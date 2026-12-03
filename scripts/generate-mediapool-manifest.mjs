import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const mediaPoolDir = path.resolve(__dirname, '../src/assets/mediapool');
const manifestPath = path.join(mediaPoolDir, 'manifest.json');
const allowedExtensions = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif']);

function jpegOrientation(data, start, end) {
  if (data.toString('ascii', start, start + 6) !== 'Exif\0\0') return 1;
  const tiff = start + 6;
  const little = data.toString('ascii', tiff, tiff + 2) === 'II';
  const read16 = offset => little ? data.readUInt16LE(offset) : data.readUInt16BE(offset);
  const read32 = offset => little ? data.readUInt32LE(offset) : data.readUInt32BE(offset);
  if (tiff + 8 > end) return 1;
  const directory = tiff + read32(tiff + 4);
  if (directory + 2 > end) return 1;
  for (let i = 0; i < read16(directory); i++) {
    const offset = directory + 2 + i * 12;
    if (offset + 12 > end) break;
    if (read16(offset) === 0x0112) return read16(offset + 8);
  }
  return 1;
}

export function imageDimensions(data) {
  if (data.length < 24) return null;
  if (data.readUInt32BE(0) === 0x89504e47) return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
  if (data.toString('ascii', 0, 3) === 'GIF') return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) };
  if (data.readUInt16BE(0) === 0xffd8) {
    let offset = 2, orientation = 1, dimensions = null;
    while (offset + 4 < data.length && data[offset] === 0xff) {
      while (data[offset] === 0xff) offset++;
      const marker = data[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = data.readUInt16BE(offset);
      if (length < 2 || offset + length > data.length) break;
      if (marker === 0xe1) orientation = jpegOrientation(data, offset + 2, offset + length);
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 7) {
        dimensions = { height: data.readUInt16BE(offset + 3), width: data.readUInt16BE(offset + 5) };
      }
      offset += length;
    }
    if (dimensions && orientation >= 5 && orientation <= 8) return { width: dimensions.height, height: dimensions.width };
    return dimensions;
  }
  if (data.toString('ascii', 8, 12) === 'WEBP') {
    const kind = data.toString('ascii', 12, 16);
    if (kind === 'VP8X' && data.length >= 30) return { width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) };
    if (kind === 'VP8 ' && data.length >= 30) return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L' && data.length >= 25) {
      const bits = data.readUInt32LE(21);
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >>> 14) & 0x3fff) };
    }
  }
  if (data.toString('ascii', 4, 8) === 'ftyp') {
    const ispe = data.indexOf(Buffer.from('ispe'));
    if (ispe >= 4 && ispe + 16 <= data.length) return { width: data.readUInt32BE(ispe + 8), height: data.readUInt32BE(ispe + 12) };
  }
  return null;
}

export async function generateMediaPoolManifest() {
  await mkdir(mediaPoolDir, { recursive: true });

  const directoryEntries = await readdir(mediaPoolDir, { withFileTypes: true });
  const images = directoryEntries
    .filter(entry => entry.isFile())
    .map(entry => entry.name)
    .filter(fileName => allowedExtensions.has(path.extname(fileName).toLowerCase()))
    .sort((a, b) => a.localeCompare(b))
    .map(fileName => `assets/mediapool/${encodeURIComponent(fileName)}`);

  const dimensions = {};
  for (const image of images) {
    const fileName = decodeURIComponent(image.slice('assets/mediapool/'.length));
    const size = imageDimensions(await readFile(path.join(mediaPoolDir, fileName)));
    if (size?.width > 0 && size?.height > 0) dimensions[image] = size;
  }
  await writeFile(manifestPath, `${JSON.stringify({ images, dimensions }, null, 2)}\n`, 'utf8');
  return images.length;
}

if (path.resolve(process.argv[1] ?? '') === __filename) {
  const count = await generateMediaPoolManifest();
  console.log(`Mediapool manifest generated (${count} images).`);
}
