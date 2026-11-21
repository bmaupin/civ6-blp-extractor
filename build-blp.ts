/** Build an experimental Civ VI BLP containing a single DDS texture. */

import fs from 'node:fs';
import path from 'node:path';
import { DXGI_FORMATS, computeTextureSize } from './blp-format.ts';

const ddsHeaderSize = 148;
const blpAlignment = 1024;
const textureTypeId = 2;
const textureRecordSize = 104;
const allocationSize = 40;

function align(size: number, alignment: number): number {
  return Math.ceil(size / alignment) * alignment;
}

function readDDS(dds: Buffer) {
  if (dds.length < ddsHeaderSize || dds.toString('ascii', 0, 4) !== 'DDS ' ||
      dds.readUInt32LE(4) !== 124 || dds.readUInt32LE(76) !== 32 ||
      !(dds.readUInt32LE(80) & 0x4) || dds.toString('ascii', 84, 88) !== 'DX10') {
    throw new Error('Expected a DDS with a DX10 header');
  }
  if (dds.readUInt32LE(132) !== 3 || dds.readUInt32LE(140) !== 1 ||
      (dds.readUInt32LE(136) & 0x4) || (dds.readUInt32LE(112) & 0x20fe00) ||
      dds.readUInt32LE(24) > 1) {
    throw new Error('Expected a single 2D DDS texture, not an array, cubemap or volume');
  }

  const width = dds.readUInt32LE(16);
  const height = dds.readUInt32LE(12);
  const mipCount = dds.readUInt32LE(28) || 1;
  if (!width || !height || width > 0xffff || height > 0xffff ||
      mipCount > Math.floor(Math.log2(Math.max(width, height))) + 1) {
    throw new Error('Invalid DDS dimensions or mip count');
  }

  const format = dds.readUInt32LE(128);
  const formatInfo = DXGI_FORMATS[format];
  if (!formatInfo) throw new Error(`Unsupported DDS DXGI format ${format}`);
  const { blockBytes, bytesPerPixel } = formatInfo;
  const flags = dds.readUInt32LE(8);
  if (bytesPerPixel && (flags & 0x8) && dds.readUInt32LE(20) !== width * bytesPerPixel) {
    throw new Error('Padded DDS rows are not supported');
  }
  const payload = dds.subarray(ddsHeaderSize);
  const expectedSize = computeTextureSize(width, height, mipCount, blockBytes, bytesPerPixel);
  if (payload.length !== expectedSize) {
    throw new Error(`Invalid DDS payload length: expected ${expectedSize}, got ${payload.length}`);
  }
  return { width, height, mipCount, format, payload };
}

function buildTexturePackage(name: string, texture: ReturnType<typeof readDDS>): Buffer {
  const nameBytes = Buffer.from(name, 'utf8');
  const nameSize = 8 + nameBytes.length + 1;
  const recordOffset = align(nameSize, 16);
  const dependencyOffset = align(recordOffset + textureRecordSize, 16);
  const data = Buffer.alloc(dependencyOffset + 8);
  data.writeUInt32LE(nameBytes.length + 1, 0);
  data.writeUInt32LE(nameBytes.length, 4);
  nameBytes.copy(data, 8);

  const record = data.subarray(recordOffset, recordOffset + textureRecordSize);
  record.writeBigUInt64LE(1n, 8); // Allocation pointers are one-based.
  record.writeUInt32LE(texture.payload.length, 40);
  record.writeUInt16LE(texture.format, 88);
  record.writeUInt16LE(texture.width, 90);
  record.writeUInt16LE(texture.height, 92);
  record.writeUInt16LE(texture.mipCount, 98);
  data.writeUInt32LE(textureTypeId, dependencyOffset);

  const types = ['char', 'BLP::TextureEntry', 'BLP::BigDataDependency']
    .map((type) => Buffer.from(`${type}\0`, 'ascii'));
  const allocations = Buffer.alloc(6 * allocationSize);
  function writeAllocation(index: number, stripe: number, offset: number, size: number,
    count: number, typePtr: bigint): void {
    const pos = index * allocationSize;
    allocations.writeUInt8(stripe, pos);
    allocations.writeUInt32LE(offset, pos + 8);
    allocations.writeUInt32LE(size, pos + 12);
    allocations.writeUInt32LE(count, pos + 16);
    allocations.writeBigUInt64LE(typePtr, pos + 32);
  }

  writeAllocation(0, 0, 0, nameSize, nameSize, 4n);
  writeAllocation(1, 0, recordOffset, textureRecordSize, 1, 5n);
  writeAllocation(2, 0, dependencyOffset, 8, 1, 6n);
  let offset = 0;
  for (const [index, type] of types.entries()) {
    writeAllocation(index + 3, 1, offset, type.length, type.length, 0n);
    offset += type.length;
  }

  // Only the typed asset stripes are emitted, not the game's package root or reflection metadata.
  return Buffer.concat([data, ...types, allocations]);
}

function buildBLP(inputDir: string, outputPath: string): void {
  const entries = fs.readdirSync(inputDir, { withFileTypes: true });
  const entry = entries[0];
  if (entries.length !== 1 || !entry?.isFile() || !/\.dds$/i.test(entry.name)) {
    throw new Error('Expected an input directory containing exactly one DDS file');
  }
  const name = entry.name.slice(0, -4);
  if (!name || name === '.' || name === '..' || name.includes('\\')) {
    throw new Error('Invalid DDS asset name');
  }

  const texture = readDDS(fs.readFileSync(path.join(inputDir, entry.name)));
  const packageData = buildTexturePackage(name, texture);
  const packageSize = align(packageData.length, blpAlignment);
  const bigDataOffset = blpAlignment + packageSize;
  const fileSize = align(bigDataOffset + texture.payload.length, blpAlignment);
  if (fileSize > 0xffffffff) throw new Error('Texture is too large for a Civ VI BLP');

  const blp = Buffer.alloc(fileSize);
  blp.write('CIVBLP', 'ascii');
  blp.writeUInt16LE(2, 6);
  blp.writeUInt32LE(blpAlignment, 8);
  blp.writeUInt32LE(packageSize, 12);
  blp.writeUInt32LE(bigDataOffset, 16);
  blp.writeUInt32LE(1, 20);
  blp.writeUInt32LE(fileSize, 24);
  packageData.copy(blp, blpAlignment);
  texture.payload.copy(blp, bigDataOffset);
  fs.writeFileSync(outputPath, blp, { flag: 'wx' });
  console.log(`Built experimental BLP: ${outputPath} (${name}; Civ VI compatibility unverified)`);
}

const args = process.argv.slice(2);
const usage = 'Usage: node build-blp.ts <asset-dir> <output.blp>\n' +
  'The directory must contain exactly one DX10 DDS. Output is experimental, not game-verified.';
if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
  console.log(usage);
} else if (args.length !== 2) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    buildBLP(args[0]!, args[1]!);
  } catch (error) {
    console.error('Error:', error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
