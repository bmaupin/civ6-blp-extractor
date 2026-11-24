/** List Civ VI BLP assets and extract stored texture mip levels as DDS. */

import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import {
  DXGI_FORMATS,
  computeTextureSize,
  parseBLPHeader,
  parsePreamble,
  readUInt64LE,
  toNumber,
  type BLPHeader,
  type AllocationEntry,
  type StripeInfo,
  type StripeMap,
  type TextureEntry,
} from './blp-format.ts';

export interface ExtractionResult {
  success: boolean;
  textureIndex: number;
  textureName: string;
  format: string;
  width: number;
  height: number;
  bc3DataSize: number;
  mainMipSize: number;
  outputPath: string;
}

function parseStripeInfo(buffer: Buffer, offset: number): StripeInfo {
  return {
    start: buffer.readUInt32LE(offset),
    size: buffer.readUInt32LE(offset + 4),
  };
}

function parsePackageHeader(packageData: Buffer, preambleOffset: number) {
  const headerOffset = preambleOffset + 16;
  const stripes: StripeInfo[] = [];

  for (let i = 0; i < 5; i++) {
    stripes.push(parseStripeInfo(packageData, headerOffset + i * 8));
  }

  const linkerDataOffset = packageData.readUInt32LE(headerOffset + 40);
  const sizeOfPackageAllocation = packageData.readUInt32LE(headerOffset + 64);

  return {
    stripes,
    linkerDataOffset,
    sizeOfPackageAllocation,
  };
}

function readRootTypeName(
  packageData: Buffer,
  stripe: StripeInfo,
): string | null {
  const slice = packageData.subarray(stripe.start, stripe.start + stripe.size);
  const end = slice.indexOf(0x00);
  const length = end >= 0 ? end : slice.length;
  const value = slice.subarray(0, length).toString('ascii');
  if (!value || !/^[\x20-\x7E]+$/.test(value)) {
    return null;
  }
  return value;
}

function chooseStripeMap(
  packageData: Buffer,
  stripes: StripeInfo[],
): StripeMap {
  const mappingA: StripeMap = {
    resourceLinker: stripes[0]!,
    packageBlock: stripes[1]!,
    tempData: stripes[2]!,
    typeInfo: stripes[3]!,
    rootTypeName: stripes[4]!,
  };
  const mappingB: StripeMap = {
    rootTypeName: stripes[0]!,
    typeInfo: stripes[1]!,
    packageBlock: stripes[2]!,
    tempData: stripes[3]!,
    resourceLinker: stripes[4]!,
  };

  const rootA = readRootTypeName(packageData, mappingA.rootTypeName);
  if (rootA && rootA.includes('BLP::')) {
    return mappingA;
  }

  const rootB = readRootTypeName(packageData, mappingB.rootTypeName);
  if (rootB && rootB.includes('BLP::')) {
    return mappingB;
  }

  return mappingA;
}

function getStripeData(
  packageData: Buffer,
  stripeMap: StripeMap,
  stripeIndex: number,
): Buffer {
  switch (stripeIndex) {
    case 0:
      return packageData.subarray(
        stripeMap.packageBlock.start,
        stripeMap.packageBlock.start + stripeMap.packageBlock.size,
      );
    case 1:
      return packageData.subarray(
        stripeMap.tempData.start,
        stripeMap.tempData.start + stripeMap.tempData.size,
      );
    case 2:
      return packageData.subarray(
        stripeMap.typeInfo.start,
        stripeMap.typeInfo.start + stripeMap.typeInfo.size,
      );
    case 3:
      return packageData.subarray(
        stripeMap.rootTypeName.start,
        stripeMap.rootTypeName.start + stripeMap.rootTypeName.size,
      );
    case 4:
      return packageData.subarray(
        stripeMap.resourceLinker.start,
        stripeMap.resourceLinker.start + stripeMap.resourceLinker.size,
      );
    default:
      return Buffer.alloc(0);
  }
}

function parseAllocationTable(
  packageData: Buffer,
  stripeMap: StripeMap,
  linkerDataOffset: number,
  entrySize = 40,
): AllocationEntry[] {
  const tempData = getStripeData(packageData, stripeMap, 1);
  const start = linkerDataOffset;
  if (start <= 0 || start >= tempData.length) {
    return [];
  }

  const entries: AllocationEntry[] = [];
  const count = Math.floor((tempData.length - start) / entrySize);

  for (let i = 0; i < count; i++) {
    const offset = start + i * entrySize;
    const stripeIndexRaw = readUInt64LE(tempData, offset);
    const stripeIndex = Number(stripeIndexRaw & BigInt(0xff));
    const byteOffset = tempData.readUInt32LE(offset + 8);
    const size = tempData.readUInt32LE(offset + 12);
    const elementCount = tempData.readUInt32LE(offset + 16);
    const userData = readUInt64LE(tempData, offset + 24);
    const typeNamePtr = readUInt64LE(tempData, offset + 32);

    entries.push({
      index: i,
      stripeIndex,
      byteOffset,
      size,
      elementCount,
      userData,
      typeNamePtr,
    });
  }

  return entries;
}

function resolveAllocation(
  ptr: bigint,
  allocations: AllocationEntry[],
): AllocationEntry | null {
  if (ptr === BigInt(0)) {
    return null;
  }
  const index = toNumber(ptr - BigInt(1));
  if (index < 0 || index >= allocations.length) {
    return null;
  }
  return allocations[index] || null;
}

function readStringFromAllocation(
  alloc: AllocationEntry,
  allocations: AllocationEntry[],
  packageData: Buffer,
  stripeMap: StripeMap,
): string | null {
  const stripeData = getStripeData(packageData, stripeMap, alloc.stripeIndex);
  const slice = stripeData.subarray(
    alloc.byteOffset,
    alloc.byteOffset + alloc.size,
  );
  if (slice.length === 0) {
    return null;
  }

  if (slice.length >= 8) {
    const ptr = readUInt64LE(slice, 0);
    const storageAlloc = resolveAllocation(ptr, allocations);
    if (storageAlloc) {
      const storageStripe = getStripeData(
        packageData,
        stripeMap,
        storageAlloc.stripeIndex,
      );
      const storage = storageStripe.subarray(
        storageAlloc.byteOffset,
        storageAlloc.byteOffset + storageAlloc.size,
      );
      if (storage.length >= 8) {
        const length = storage.readUInt32LE(4);
        if (length > 0 && length <= storage.length - 8) {
          return storage.subarray(8, 8 + length).toString('utf8');
        }
      }
    }
  }

  const zero = slice.indexOf(0x00);
  const end = zero >= 0 ? zero : slice.length;
  const text = slice.subarray(0, end).toString('utf8');
  if (!text || !/^[\x20-\x7E]+$/.test(text)) {
    return null;
  }
  return text;
}

function readStringFromPtr(
  ptr: bigint,
  allocations: AllocationEntry[],
  packageData: Buffer,
  stripeMap: StripeMap,
): string {
  const alloc = resolveAllocation(ptr, allocations);
  if (!alloc) {
    return '';
  }
  return (
    readStringFromAllocation(alloc, allocations, packageData, stripeMap) || ''
  );
}

function getTypeName(
  alloc: AllocationEntry,
  allocations: AllocationEntry[],
  packageData: Buffer,
  stripeMap: StripeMap,
): string {
  if (alloc.typeNamePtr === BigInt(0)) {
    return '';
  }
  return readStringFromPtr(
    alloc.typeNamePtr,
    allocations,
    packageData,
    stripeMap,
  );
}

function readTextureEntry(
  alloc: AllocationEntry,
  allocations: AllocationEntry[],
  packageData: Buffer,
  stripeMap: StripeMap,
): TextureEntry | null {
  const stripeData = getStripeData(packageData, stripeMap, alloc.stripeIndex);
  const data = stripeData.subarray(
    alloc.byteOffset,
    alloc.byteOffset + alloc.size,
  );
  if (data.length < 88) {
    return null;
  }

  const namePtr = readUInt64LE(data, 8);
  const name = readStringFromPtr(namePtr, allocations, packageData, stripeMap);
  const offset = Number(readUInt64LE(data, 32));
  const size = data.readUInt32LE(40);
  const format = data.readUInt16LE(72);
  const width = data.readUInt16LE(76);
  const height = data.readUInt16LE(78);
  const mips = data.readUInt8(84);
  const droppedMips = data.readUInt8(86);

  return {
    name,
    width,
    height,
    mips,
    droppedMips,
    format,
    offset,
    size,
  };
}

function getTextureEntries(buffer: Buffer, header: BLPHeader): TextureEntry[] {
  try {
    const packageData = buffer.subarray(
      header.packageDataOffset,
      header.packageDataOffset + header.packageDataSize,
    );

    const preamble = parsePreamble(packageData, 0);
    if (preamble.version !== 5) {
      return [];
    }

    const packageHeader = parsePackageHeader(packageData, 0);
    const stripeMap = chooseStripeMap(packageData, packageHeader.stripes);

    const allocations = parseAllocationTable(
      packageData,
      stripeMap,
      packageHeader.linkerDataOffset,
      packageHeader.sizeOfPackageAllocation || 40,
    );

    if (allocations.length === 0) {
      return [];
    }

    const textures: TextureEntry[] = [];
    let debugTextureCount = 0;
    for (const alloc of allocations) {
      const typeName = getTypeName(alloc, allocations, packageData, stripeMap);
      if (!typeName || !typeName.endsWith('TextureEntry')) {
        continue;
      }

      const entry = readTextureEntry(
        alloc,
        allocations,
        packageData,
        stripeMap,
      );
      if (entry) {
        textures.push(entry);
        debugTextureCount++;
        if (debugTextureCount <= 3 || debugTextureCount > textures.length - 3) {
          // Log first 3 and last 3 for debugging
          if (process.env.DEBUG_TEXTURES) {
            console.log(
              `  [DEBUG] Texture ${textures.length - 1}: ${entry.name} ${entry.width}x${entry.height}, format=${entry.format}, offset=${entry.offset}`,
            );
          }
        }
      }
    }

    // BigData is ordered by payload offset, so sort to align indices.
    textures.sort((a, b) => a.offset - b.offset);
    return textures;
  } catch {
    return [];
  }
}

const bigDataEntryTypes = [
  'VertexBuffer',
  'IndexBuffer',
  'Texture',
  'Animation',
  'Blob',
  'TBuffer',
  'StructuredBuffer',
] as const;

type RawBigDataAsset = {
  type: 'Blob' | 'Animation' | 'StructuredBuffer' | 'IndexBuffer' | 'VertexBuffer';
  name: string;
  payload: { offset: bigint; size: number } | null;
};

type BlockTexture = {
  width: number;
  height: number;
  blockOffset: number;
  indexOffset: number;
  blockSize: number;
  bytesPerIndex: number;
};

type TBufferAsset = {
  type: 'TBuffer';
  name: string;
  image?: BlockTexture;
  offset: number;
  size: number;
  elementCount: number;
  format: number;
};

type BigDataAsset =
  | { type: 'Texture'; name: string; texture: TextureEntry }
  | RawBigDataAsset
  | TBufferAsset;

function readPackageAssets(
  packageData: Buffer,
  count: number,
): BigDataAsset[] | null {
  const dependencyType = 'BLP::BigDataDependency\0';
  const entryMapType = 'BLP::Package::EntryMap\0';
  const hasDependencies = packageData.includes(dependencyType);
  const lastType = hasDependencies ? dependencyType : entryMapType;
  const allocationSize = 40;
  // In these packages, the last string in the type stripe is immediately
  // followed by the 40-byte allocation records for the asset package.
  const typeOffset = packageData.lastIndexOf(lastType);
  if (typeOffset < 0) return null;
  const tableOffset = typeOffset + lastType.length;
  const allocations: AllocationEntry[] = [];
  for (
    let pos = tableOffset;
    pos + allocationSize <= packageData.length;
    pos += allocationSize
  ) {
    const stripeIndex = packageData[pos]!;
    const size = packageData.readUInt32LE(pos + 12);
    if (size === 0) break;
    allocations.push({
      index: allocations.length,
      stripeIndex,
      byteOffset: packageData.readUInt32LE(pos + 8),
      size,
      elementCount: packageData.readUInt32LE(pos + 16),
      userData: packageData.readBigUInt64LE(pos + 24),
      typeNamePtr: packageData.readBigUInt64LE(pos + 32),
    });
  }

  const last = allocations.at(-1);
  if (last?.stripeIndex !== 1 || last.size !== lastType.length) return null;
  const typeStripe = typeOffset - last.byteOffset;
  const dataSize = allocations.reduce((end, alloc) =>
    alloc.stripeIndex === 0 ? Math.max(end, alloc.byteOffset + alloc.size) : end,
  0);
  const dataStripe = typeStripe - dataSize;
  if (dataStripe < 0 || dataSize === 0) return null;

  function allocationData(alloc: AllocationEntry): Buffer | null {
    const base = alloc.stripeIndex === 0 ? dataStripe : typeStripe;
    const end = alloc.stripeIndex === 0 ? typeStripe : tableOffset;
    const start = base + alloc.byteOffset;
    return start + alloc.size <= end
      ? packageData.subarray(start, start + alloc.size)
      : null;
  }

  function typeOf(alloc: AllocationEntry): string {
    const typeAlloc = resolveAllocation(alloc.typeNamePtr, allocations);
    if (!typeAlloc || typeAlloc.stripeIndex !== 1) return '';
    const text = allocationData(typeAlloc);
    return text?.at(-1) === 0 ? text.toString('ascii', 0, -1 + text.length) : '';
  }

  const entriesToRead: { type: (typeof bigDataEntryTypes)[number]; array: AllocationEntry; index: number }[] = [];
  if (hasDependencies) {
    const dependencies = allocations.find((alloc) =>
      alloc.stripeIndex === 0 && typeOf(alloc) === 'BLP::BigDataDependency',
    );
    if (!dependencies || dependencies.elementCount !== count || dependencies.size !== count * 8) {
      return null;
    }
    const records = allocationData(dependencies);
    if (!records) return null;

    const arrays = bigDataEntryTypes.map((type) => allocations.find((alloc) =>
      alloc.stripeIndex === 0 && typeOf(alloc) === `BLP::${type}Entry`,
    ));
    for (let pos = 0; pos < records.length; pos += 8) {
      const typeId = records.readUInt32LE(pos);
      const index = records.readUInt32LE(pos + 4);
      const type = bigDataEntryTypes[typeId];
      const array = arrays[typeId];
      if (!type || !array || index >= array.elementCount) return null;
      entriesToRead.push({ type, array, index });
    }
  } else {
    const records: ((typeof entriesToRead)[number] & { offset: bigint })[] = [];
    for (const array of allocations) {
      if (array.stripeIndex !== 0) continue;
      const typeName = typeOf(array);
      if (typeName !== 'BLP::TextureEntry' && typeName !== 'BLP::TBufferEntry') continue;
      const type = typeName === 'BLP::TextureEntry' ? 'Texture' : 'TBuffer';
      const stride = type === 'Texture' ? 104 : 72;
      const data = allocationData(array);
      if (!data || data.length !== stride * array.elementCount) return null;
      for (let index = 0; index < array.elementCount; index++) {
        records.push({ type, array, index, offset: data.readBigUInt64LE(index * stride + 32) });
      }
    }
    if (records.length !== count) return null;
    records.sort((first, second) => first.offset < second.offset ? -1 : Number(first.offset > second.offset));
    for (const record of records) entriesToRead.push(record);
  }
  function readName(ptr: bigint): string {
    const nameAlloc = resolveAllocation(ptr, allocations);
    const string = nameAlloc && nameAlloc.stripeIndex === 0 && typeOf(nameAlloc) === 'char'
      ? allocationData(nameAlloc)
      : null;
    const length = string && string.length >= 9 ? string.readUInt32LE(4) : 0;
    return string && length > 0 && length < string.length - 8 && string[8 + length] === 0
      ? string.toString('utf8', 8, 8 + length)
      : '';
  }

  const blockTextures = new Map<string, BlockTexture>();
  if (entriesToRead.some(({ type }) => type === 'TBuffer')) {
    for (const array of allocations) {
      if (array.stripeIndex !== 0 || typeOf(array) !== 'ForgeUI::BCTexturePackageEntry') continue;
      const data = allocationData(array);
      const stride = 112;
      if (!data || data.length !== stride * array.elementCount) continue;
      for (let pos = 0; pos < data.length; pos += stride) {
        const name = readName(data.readBigUInt64LE(pos + 56));
        if (!name) continue;
        blockTextures.set(name, {
          width: data.readUInt16LE(pos + 84),
          height: data.readUInt16LE(pos + 86),
          blockOffset: data.readUInt32LE(pos + 96),
          indexOffset: data.readUInt32LE(pos + 100),
          blockSize: data.readUInt16LE(pos + 104),
          bytesPerIndex: data.readUInt16LE(pos + 106),
        });
      }
    }
  }

  const assets: BigDataAsset[] = [];
  for (const { type, array, index } of entriesToRead) {
    const stride = array.size / array.elementCount;
    const entries = allocationData(array);
    if (!entries || !Number.isInteger(stride) || stride < 16) return null;
    const name = readName(entries.readBigUInt64LE(index * stride + 8));
    if (type === 'Texture') {
      if (stride !== 104) return null;
      const record = entries.subarray(index * stride, (index + 1) * stride);
      // This Civ VI record stores the dimensions and mip count of the payload directly.
      const texture: TextureEntry = {
        name,
        offset: Number(record.readBigUInt64LE(32)),
        size: record.readUInt32LE(40),
        format: record.readUInt16LE(88),
        width: record.readUInt16LE(90),
        height: record.readUInt16LE(92),
        mips: record.readUInt16LE(98),
        droppedMips: 0,
      };
      assets.push({ type, name, texture });
    } else if (type === 'Blob' || type === 'Animation' || type === 'StructuredBuffer' ||
      type === 'IndexBuffer' || type === 'VertexBuffer') {
      const start = index * stride;
      const expectedStride = type === 'Blob' || type === 'Animation' ? 64 : 72;
      const payload = stride === expectedStride ? {
        offset: entries.readBigUInt64LE(start + 32),
        size: entries.readUInt32LE(start + 40),
      } : null;
      assets.push({ type, name, payload });
    } else if (type === 'TBuffer') {
      if (stride !== 72) return null;
      const start = index * stride;
      assets.push({
        type, name, image: blockTextures.get(name),
        offset: Number(entries.readBigUInt64LE(start + 32)),
        size: entries.readUInt32LE(start + 40),
        elementCount: entries.readUInt32LE(start + 64),
        format: entries.readUInt32LE(start + 68),
      });
    }
  }
  return assets;
}

function getBigDataAssets(buffer: Buffer, header: BLPHeader): BigDataAsset[] {
  if (header.bigDataCount === 0) return [];
  const packageData = buffer.subarray(
    header.packageDataOffset,
    header.packageDataOffset + header.packageDataSize,
  );
  const assets = readPackageAssets(packageData, header.bigDataCount);
  if (assets) return assets;

  const textures = getTextureEntries(buffer, header);
  if (textures.length === header.bigDataCount) {
    return textures.map((texture) => ({ type: 'Texture', name: texture.name, texture }));
  }
  return [];
}

function hasMetadataLikePrefix(name: string): boolean {
  // Common metadata/member-name prefixes observed in package strings
  if (/^m_/i.test(name)) return true;
  if (/^(dw|qw|by)(_|[A-Z])/i.test(name)) return true;
  if (/^(w|n|p)(_|[A-Z])/.test(name)) return true;

  // Type-ish names are not texture asset names
  if (/^(u?int\d*|float\d*|bool|char)\b/i.test(name)) return true;
  if (/^fgx/i.test(name)) return true;

  return false;
}

function isLikelyTextureAssetName(name: string): boolean {
  if (name.length < 6 || name.length > 120) return false;
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name)) return false;

  // Civ 6 texture assets we care about consistently use underscores.
  if (!name.includes('_')) return false;

  if (hasMetadataLikePrefix(name)) return false;

  const lowerName = name.toLowerCase();

  // Exclude common package/system metadata labels
  if (
    lowerName.includes('stripe') ||
    lowerName.includes('package') ||
    lowerName.includes('entry') ||
    lowerName.includes('linker') ||
    lowerName.includes('allocator') ||
    lowerName.includes('library') ||
    lowerName.includes('class') ||
    lowerName === 'm_sz' ||
    lowerName === 'sz'
  ) {
    return false;
  }

  // Texture names are usually at least two tokens, often three+.
  const tokens = name.split('_').filter((token) => token.length > 0);
  if (tokens.length < 2) return false;

  return true;
}

function normaliseTokens(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0)
    .map((token) =>
      token.endsWith('s') && token.length > 3 ? token.slice(0, -1) : token,
    );
}

function tokenMatches(a: string, b: string): boolean {
  return (
    a === b ||
    a.startsWith(b) ||
    b.startsWith(a) ||
    a.endsWith(b) ||
    b.endsWith(a)
  );
}

function looksLikeContainerLabelForFile(
  candidateName: string,
  blpPath: string,
): boolean {
  const fileStem = path.basename(blpPath, path.extname(blpPath));
  const candidateTokens = normaliseTokens(candidateName);
  const fileTokens = normaliseTokens(fileStem);

  if (candidateTokens.length === 0 || fileTokens.length === 0) {
    return false;
  }

  let matches = 0;
  for (const c of candidateTokens) {
    if (fileTokens.some((f) => tokenMatches(c, f))) {
      matches++;
    }
  }

  // Treat as a container label if all candidate tokens match file stem tokens,
  // with at least 2 matches to avoid accidental single-token drops.
  return matches >= 2 && matches === candidateTokens.length;
}

function maybeSkipLeadingContainerLabel(
  names: string[],
  blpPath?: string,
): string[] {
  if (!blpPath || names.length === 0) {
    return names;
  }

  if (looksLikeContainerLabelForFile(names[0]!, blpPath)) {
    return names.slice(1);
  }

  return names;
}

function getTextureNameByIndex(
  buffer: Buffer,
  header: BLPHeader,
  textureIndex: number,
  blpPath?: string,
): string {
  // First preference: resolve texture name from parsed TextureEntry metadata.
  const textureEntries = getTextureEntries(buffer, header);
  const entryNames = textureEntries.map((entry) => entry.name);
  const alignedEntryNames = maybeSkipLeadingContainerLabel(entryNames, blpPath);
  if (textureIndex >= 0 && textureIndex < alignedEntryNames.length) {
    const entryName = alignedEntryNames[textureIndex];
    if (entryName && entryName.length > 0) {
      return entryName;
    }
  }

  // Civ 6 BLPs have package data with mostly zeroed headers, so Civ 7-style
  // metadata parsing is unreliable. Texture names are still present as
  // null-terminated strings, mixed with lots of metadata field/type names.
  // We scan for strings and filter with asset-focused heuristics.

  try {
    const packageData = buffer.subarray(
      header.packageDataOffset,
      header.packageDataOffset + header.packageDataSize,
    );

    const names: string[] = [];

    // Scan through package data for asset name strings
    for (let i = 0; i < packageData.length - 1; i++) {
      if (packageData[i] === 0) continue;

      // Find the end of potential string
      let end = i;
      while (end < packageData.length && packageData[end] !== 0) {
        end++;
      }

      const length = end - i;
      if (length >= 4 && length <= 120) {
        const str = packageData.subarray(i, end).toString('utf8');
        if (isLikelyTextureAssetName(str)) {
          // Only add if not already in list (avoid duplicates)
          if (!names.includes(str)) {
            names.push(str);
          }
        }
      }

      // Skip to end of this string
      i = end;
    }

    const alignedNames = maybeSkipLeadingContainerLabel(names, blpPath);

    // Prefer a list aligned with BigData count when possible.
    if (alignedNames.length >= header.bigDataCount && header.bigDataCount > 0) {
      const namesByBigData = alignedNames.slice(0, header.bigDataCount);
      if (textureIndex < namesByBigData.length) {
        return namesByBigData[textureIndex]!;
      }
    }

    // Fallback: return by scanned index if available.
    if (textureIndex < alignedNames.length) {
      return alignedNames[textureIndex]!;
    }
  } catch (error) {
    // If anything goes wrong, fall back to generic name
  }

  return `texture_${textureIndex}`;
}

export function extractTextureByName(
  blpPath: string,
  targetTextureName: string,
  outputDir: string,
): ExtractionResult {
  if (!fs.existsSync(blpPath)) {
    throw new Error(`File not found: ${blpPath}`);
  }

  const buffer = fs.readFileSync(blpPath);
  const header = parseBLPHeader(buffer);
  const assets = getBigDataAssets(buffer, header);
  const normaliseName = (name: string) => name.toLowerCase().replace(/\.dds$/, '');
  const target = normaliseName(targetTextureName);
  const textureIndex = assets.findIndex(
    (asset) => (asset.type === 'Texture' || (asset.type === 'TBuffer' && asset.image)) &&
      normaliseName(asset.name) === target,
  );
  const asset = assets[textureIndex];
  if (asset?.type === 'TBuffer') {
    return writeTBufferDDS(buffer, header, textureIndex, outputDir, asset);
  }
  if (asset?.type !== 'Texture') {
    throw new Error(
      `Texture not found in metadata: ${targetTextureName} (${path.basename(blpPath)})`,
    );
  }

  return writeTextureDDS(buffer, header, textureIndex, outputDir, asset.texture);
}

function writeTBufferDDS(
  buffer: Buffer,
  header: BLPHeader,
  index: number,
  outputDir: string,
  asset: TBufferAsset,
): ExtractionResult {
  const { image, name, offset, size, format, elementCount } = asset;
  if (!image || format !== 42 || size !== elementCount * 4 || size === 0) {
    throw new Error(`Unsupported TBuffer image layout for BigData entry ${index}`);
  }
  const start = header.bigDataOffset + offset;
  if (!Number.isSafeInteger(start) || start + size > buffer.length) {
    throw new Error(`Invalid payload range for TBuffer ${index}`);
  }
  const { width, height, blockSize, bytesPerIndex } = image;
  const blockStart = image.blockOffset * 4;
  const indexStart = image.indexOffset * 4;
  const blockBytes = blockSize * blockSize * 4;
  const columns = Math.ceil(width / blockSize);
  const rows = Math.ceil(height / blockSize);
    if (!width || !height || (blockSize !== 1 && blockSize !== 2 && blockSize !== 4) ||
      (bytesPerIndex !== 1 && bytesPerIndex !== 2) ||
      indexStart <= blockStart || (indexStart - blockStart) % blockBytes !== 0 ||
      indexStart + columns * rows * bytesPerIndex > size) {
    throw new Error(`Invalid block table for TBuffer ${index}`);
  }
  const payload = buffer.subarray(start, start + size);
  const pixels = Buffer.alloc(width * height * 4);
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const tile = payload.readUIntLE(indexStart + (row * columns + column) * bytesPerIndex, bytesPerIndex);
      const source = blockStart + tile * blockBytes;
      if (source + blockBytes > indexStart) throw new Error(`Invalid block index for TBuffer ${index}`);
      const firstX = column * blockSize;
      const firstY = row * blockSize;
      const copyBytes = Math.min(blockSize, width - firstX) * 4;
      for (let localY = 0; localY < blockSize && firstY + localY < height; localY++) {
        const sourceRow = source + localY * blockSize * 4;
        const destination = ((firstY + localY) * width + firstX) * 4;
        payload.copy(pixels, destination, sourceRow, sourceRow + copyBytes);
      }
    }
  }
  return writeTextureDDS(buffer, header, index, outputDir, {
    name, offset, size, width, height, format: 28, mips: 1, droppedMips: 0,
  }, pixels);
}

/**
 * Extract texture payload from BigData as DDS using TextureEntry metadata.
 */
function writeTextureDDS(
  buffer: Buffer,
  header: BLPHeader,
  textureIndex: number,
  outputDir: string,
  entry: TextureEntry,
  decodedPayload?: Buffer,
): ExtractionResult {
  const textureName = entry.name || `texture_${textureIndex}`;
  const format = entry.format;
  const formatInfo = DXGI_FORMATS[format];
  const blockBytes = formatInfo?.blockBytes;
  const bytesPerPixel = formatInfo?.bytesPerPixel;

  const width = Math.max(1, Math.floor(entry.width / 2 ** entry.droppedMips));
  const height = Math.max(1, Math.floor(entry.height / 2 ** entry.droppedMips));
  const mipCount = entry.mips - entry.droppedMips;
  if (entry.width === 0 || entry.height === 0 || mipCount < 1 ||
      mipCount > Math.floor(Math.log2(Math.max(width, height))) + 1) {
    throw new Error(`Invalid dimensions or mip count for texture ${textureIndex}`);
  }

  const payloadOffset = header.bigDataOffset + entry.offset;
  const payloadSize = entry.size;
  if (!Number.isSafeInteger(payloadOffset) || payloadOffset < header.bigDataOffset ||
      payloadSize === 0 || payloadOffset + payloadSize > buffer.length) {
    throw new Error(`Invalid payload range for texture ${textureIndex}`);
  }

  const payload = decodedPayload ?? buffer.subarray(payloadOffset, payloadOffset + payloadSize);

  const expectedSize = computeTextureSize(
    width,
    height,
    mipCount,
    blockBytes,
    bytesPerPixel,
  );
  const mainMipSize = computeTextureSize(
    width,
    height,
    1,
    blockBytes,
    bytesPerPixel,
  );

  console.log(`\nTexture ${textureIndex}: ${textureName}`);
  console.log(`  Format: DXGI ${format} (${formatInfo?.name || 'UNKNOWN'})`);
  console.log(`  Stored size: ${width}x${height}, mips=${mipCount}`);
  console.log(`  Offset in BigData: ${payloadOffset - header.bigDataOffset}`);
  console.log(`  Payload size: ${payload.length} bytes`);
  if (expectedSize > 0 && expectedSize !== payload.length) {
    console.log(
      `  ⚠️  Size mismatch: expected ${expectedSize}, found ${payload.length}`,
    );
  }

  const ddsHeader = buildDDSHeaderDX10(
    width,
    height,
    mipCount,
    format,
    blockBytes,
    bytesPerPixel,
  );
  const ddsFile = Buffer.concat([ddsHeader, payload]);

  const fileName = path.basename(textureName.replaceAll('\\', '/'));
  const outputFileName = /\.dds$/i.test(fileName) ? fileName : `${fileName}.dds`;
  const outputPath = path.join(outputDir, outputFileName);
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(outputPath, ddsFile);
  console.log(`  Saved DDS: ${outputPath}`);

  return {
    success: true,
    textureIndex,
    textureName,
    format: formatInfo?.name || `DXGI_${format}`,
    width,
    height,
    bc3DataSize: payload.length,
    mainMipSize: mainMipSize,
    outputPath,
  };
}

/**
 * Build DDS header using DX10 extension for arbitrary DXGI formats.
 */
function buildDDSHeaderDX10(
  width: number,
  height: number,
  mipCount: number,
  dxgiFormat: number,
  blockBytes?: number,
  bytesPerPixel?: number,
): Buffer {
  const header = Buffer.alloc(148, 0);

  // DDS magic
  header.write('DDS ', 0, 4, 'ascii');

  // DDS_HEADER
  header.writeUInt32LE(124, 4); // dwSize

  // Flags
  const DDSD_CAPS = 0x1;
  const DDSD_HEIGHT = 0x2;
  const DDSD_WIDTH = 0x4;
  const DDSD_PIXELFORMAT = 0x1000;
  const DDSD_MIPMAPCOUNT = 0x20000;
  const DDSD_LINEARSIZE = 0x80000;
  const DDSD_PITCH = 0x8;

  let flags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT;
  if (mipCount > 1) {
    flags |= DDSD_MIPMAPCOUNT;
  }
  if (blockBytes) {
    flags |= DDSD_LINEARSIZE;
  } else if (bytesPerPixel) {
    flags |= DDSD_PITCH;
  }

  header.writeUInt32LE(flags, 8);

  header.writeUInt32LE(height, 12); // dwHeight
  header.writeUInt32LE(width, 16); // dwWidth

  // dwPitchOrLinearSize
  if (blockBytes) {
    const topSize =
      Math.max(1, Math.ceil(width / 4)) *
      Math.max(1, Math.ceil(height / 4)) *
      blockBytes;
    header.writeUInt32LE(topSize, 20);
  } else if (bytesPerPixel) {
    header.writeUInt32LE(width * bytesPerPixel, 20);
  }

  header.writeUInt32LE(0, 24); // dwDepth
  header.writeUInt32LE(mipCount, 28); // dwMipMapCount

  // DDS_PIXELFORMAT (32 bytes at offset 76)
  header.writeUInt32LE(32, 76); // dwSize
  header.writeUInt32LE(0x4, 80); // dwFlags = DDPF_FOURCC
  header.write('DX10', 84, 4, 'ascii'); // dwFourCC

  // Caps
  const DDSCAPS_COMPLEX = 0x8;
  const DDSCAPS_TEXTURE = 0x1000;
  const DDSCAPS_MIPMAP = 0x400000;
  let caps = DDSCAPS_TEXTURE;
  if (mipCount > 1) {
    caps |= DDSCAPS_COMPLEX | DDSCAPS_MIPMAP;
  }
  header.writeUInt32LE(caps, 108);

  // DDS_HEADER_DXT10
  header.writeUInt32LE(dxgiFormat, 128);
  header.writeUInt32LE(3, 132); // D3D10_RESOURCE_DIMENSION_TEXTURE2D
  header.writeUInt32LE(0, 136); // miscFlag
  header.writeUInt32LE(1, 140); // array size
  header.writeUInt32LE(0, 144); // miscFlags2

  return header;
}

function writeRawAsset(
  buffer: Buffer,
  header: BLPHeader,
  index: number,
  outputDir: string,
  asset: RawBigDataAsset,
): void {
  const kind = asset.type.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  if (!asset.payload) throw new Error(`Unsupported record layout for ${kind} ${index}`);
  const { offset, size } = asset.payload;
  const start = BigInt(header.bigDataOffset) + offset;
  const end = start + BigInt(size);
  if (size === 0 || end > BigInt(buffer.length)) {
    throw new Error(`Invalid payload range for ${kind} ${index}`);
  }

  const prefix = kind.replaceAll(' ', '_');
  const extension = asset.type === 'Animation' ? 'fgx' : 'bin';
  const outputName = `${prefix}_${index}.${extension}`;
  const outputPath = path.join(outputDir, outputName);
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(outputPath, buffer.subarray(Number(start), Number(end)));
  console.log(`\n${asset.type} ${index}: ${asset.name || '(unnamed)'}`);
  console.log(`  Payload size: ${size} bytes`);
  console.log(`  Saved raw ${kind}: ${outputPath}`);
}

async function main() {
  const args = process.argv.slice(2);
  const listOnly = args.includes('--list') || args.includes('-l');
  const positionalArgs = args.filter((arg) => arg !== '--list' && arg !== '-l');

  if (positionalArgs.length < 1) {
    console.log(
      'Usage: node extract-texture.ts <blp-file> [BigData-index] [output-dir] [--list|-l]',
    );
    console.log('Use --list to find the BigData index. Textures are saved as DDS.');
    console.log(
      'Raw outputs: blob_<index>.bin, animation_<index>.fgx, structured_buffer_<index>.bin, ' +
      'index_buffer_<index>.bin, vertex_buffer_<index>.bin.',
    );
    process.exit(1);
  }

  const blpPath = positionalArgs[0]!;
  const indexArg = positionalArgs[1] ?? '0';
  const textureIndex = Number(indexArg);
  const outputDir = positionalArgs[2] || './output';

  if (!fs.existsSync(blpPath)) {
    console.error(`File not found: ${blpPath}`);
    process.exit(1);
  }

  if (!listOnly && (!/^\d+$/.test(indexArg) || !Number.isSafeInteger(textureIndex))) {
    console.error(
      `Invalid BigData index: ${indexArg}. Expected a non-negative integer.`,
    );
    process.exit(1);
  }

  const action = listOnly ? 'Listing assets in' : 'Extracting asset from';
  console.log(`\n📦 ${action}: ${path.basename(blpPath)}`);

  const buffer = fs.readFileSync(blpPath);
  const header = parseBLPHeader(buffer);

  console.log(`\nBLP Info:`);
  console.log(`  Magic: ${header.magic}`);
  console.log(`  File size: ${header.fileSize} bytes`);
  console.log(`  BigData offset: ${header.bigDataOffset}`);
  console.log(`  BigData count: ${header.bigDataCount}`);
  if (listOnly) {
    const assets = getBigDataAssets(buffer, header);
    console.log('\nBigData assets:');
    if (header.bigDataCount === 0) {
      console.log('  (No assets found in BigData)');
    } else if (assets.length === 0) {
      throw new Error('Unable to read the BigData asset table');
    }
    for (const [index, { type, name }] of assets.entries()) {
      console.log(`  ${index.toString().padStart(3, ' ')}: [${type}] ${name || '(unnamed)'}`);
    }
    return;
  }

  if (header.bigDataCount === 0) throw new Error('No BigData section in this BLP');
  if (textureIndex >= header.bigDataCount) {
    throw new Error(`BigData index ${textureIndex} out of range (max ${header.bigDataCount - 1})`);
  }
  const assets = getBigDataAssets(buffer, header);
  const asset = assets[textureIndex];
  if (!asset) throw new Error('Unable to read the BigData asset table');
  if (asset.type === 'Texture') {
    writeTextureDDS(buffer, header, textureIndex, outputDir, asset.texture);
  } else if (asset.type === 'TBuffer' && asset.image) {
    writeTBufferDDS(buffer, header, textureIndex, outputDir, asset);
  } else if ('payload' in asset) {
    writeRawAsset(buffer, header, textureIndex, outputDir, asset);
  } else {
    throw new Error(`BigData entry ${textureIndex} has unsupported asset type ${asset.type}`);
  }
  console.log('\n✅ Extraction complete!');
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((error) => {
    console.error('Error:', error.message);
    process.exit(1);
  });
}
