/**
 * Regression tests for listing assets and extracting DDS payloads from Civ 6 BLP files.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractTextureByName } from '../extract-texture.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const blpPath = path.join(projectRoot, 'workdir/assets/leader_amanitore.blp');
const nubiaIconsPath = path.join(projectRoot, 'workdir/assets/nubia_icons.blp');
const extractorPath = path.join(projectRoot, 'extract-texture.ts');
const scratchDir = path.join(projectRoot, 'workdir/tmp');

function makeOutputDir(): string {
  fs.mkdirSync(scratchDir, { recursive: true });
  return fs.mkdtempSync(path.join(scratchDir, 'test-extract-texture-'));
}

function readFile(filePath: string): Buffer {
  assert.ok(fs.existsSync(filePath), `Missing file: ${filePath}`);
  return fs.readFileSync(filePath);
}

function getDdsPayload(dds: Buffer): Buffer {
  assert.ok(dds.length >= 128, 'DDS file too small to contain a header');

  const fourCC = dds.subarray(84, 88).toString('ascii');
  const headerSize = fourCC === 'DX10' ? 148 : 128;

  assert.ok(dds.length >= headerSize, 'DDS file shorter than declared header');
  return dds.subarray(headerSize);
}

function runExactMatchExtractionTest(
  sourceBlpRelativePath: string,
  textureName: string,
  referenceRelativePath: string,
) {
  const sourceBlpPath = path.resolve(projectRoot, sourceBlpRelativePath);
  const referencePath = path.resolve(projectRoot, referenceRelativePath);

  const result = extractTextureByName(sourceBlpPath, textureName, makeOutputDir());
  const extractedPath = result.outputPath;
  const extracted = readFile(extractedPath);
  const reference = readFile(referencePath);

  const extractedPayload = getDdsPayload(extracted);
  const referencePayload = getDdsPayload(reference);

  assert.equal(
    extractedPayload.length,
    referencePayload.length,
    `Payload size mismatch for ${textureName}`,
  );
  assert.ok(
    extractedPayload.equals(referencePayload),
    `Texture payload mismatch for ${textureName}`,
  );
  return extracted;
}

test('lists all 76 BigData assets in leader_amanitore.blp', () => {
  assert.ok(fs.existsSync(blpPath), `Missing fixture: ${blpPath}`);

  const stdout = execFileSync(
    process.execPath,
    [extractorPath, blpPath, '--list'],
    { encoding: 'utf8' },
  );
  assert.match(stdout, /^\s*BigData count: 76$/m);

  const rows = stdout.split(/\r?\n/).filter((line) => /^\s*\d+:/.test(line));
  assert.equal(rows.length, 76);

  const assets = rows.map((row, index) => {
    const match = /^\s*(\d+): \[([^\]]+)\] (.+)$/.exec(row);
    assert.ok(match, `Invalid asset row: ${row}`);
    assert.equal(Number(match[1]), index);
    return { index, type: match[2]!, name: match[3]! };
  });

  const counts = new Map<string, number>();
  for (const { type } of assets) {
    counts.set(type, (counts.get(type) ?? 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(counts), {
    Texture: 21,
    Blob: 21,
    Animation: 20,
    StructuredBuffer: 10,
    IndexBuffer: 1,
    VertexBuffer: 3,
  });

  assert.deepEqual(
    assets.filter(({ type }) => type === 'Texture').map(({ index, name }) => [index, name]),
    [
      [0, 'Cornea_AO'],
      [2, 'amanitoreskin_translucency'],
      [4, 'aminatore_clothing_albedo'],
      [6, 'aminatore_clothing_anisotropicrotation'],
      [8, 'aminatore_clothing_anisotropy'],
      [10, 'aminatore_clothing_ao'],
      [12, 'aminatore_clothing_fuzz'],
      [14, 'aminatore_clothing_gloss'],
      [16, 'aminatore_clothing_metalness'],
      [18, 'aminatore_clothing_normal'],
      [20, 'aminatore_clothing_translucency'],
      [22, 'aminatore_skin_AO2'],
      [24, 'aminatore_skin_Base'],
      [26, 'aminatore_skin_blur'],
      [28, 'aminatore_skin_fuzz'],
      [30, 'aminatore_skin_gloss'],
      [32, 'aminatore_skin_normal'],
      [34, 'cornea_baseTexBaked'],
      [36, 'cornean_baseTexBaked'],
      [38, 'opac'],
      [40, 'leader_filmgrain'],
    ],
  );
  assert.deepEqual(assets[56], {
    index: 56,
    type: 'Animation',
    name: 'LEAD_NUBI_Amanitore_First Meet',
  });
  assert.deepEqual(
    assets.filter(({ name }) => name === 'ResultVB').map(({ index, type }) => [index, type]),
    [[67, 'VertexBuffer'], [71, 'VertexBuffer'], [75, 'VertexBuffer']],
  );
});

test('lists all 62 BigData assets in nubia_icons.blp without a dependency table', () => {
  const stdout = execFileSync(
    process.execPath,
    [extractorPath, '--list', nubiaIconsPath],
    { encoding: 'utf8' },
  );
  assert.match(stdout, /^\s*BigData count: 62$/m);

  const rows = stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => /^\d+:/.test(line));
  assert.equal(rows.length, 62);
  assert.deepEqual(rows.slice(0, 3), [
    '0: [Texture] Page_0',
    '1: [Texture] Page_1',
    '2: [TBuffer] NubiaScenario_Civics128',
  ]);
  for (const [index, row] of rows.entries()) {
    if (index >= 2) assert.match(row, new RegExp(`^${index}: \\[TBuffer\\] (?!\\(unnamed\\)$).+$`));
  }
  assert.equal(rows.at(-1), '61: [TBuffer] NubiaScenario_CivSymbols55');
});

function assertNubiaDds(filePath: string, width: number, height: number, sha256: string) {
  const dds = readFile(filePath);
  assert.equal(dds.toString('ascii', 0, 4), 'DDS ');
  assert.equal(dds.readUInt32LE(12), height);
  assert.equal(dds.readUInt32LE(16), width);
  assert.equal(dds.readUInt32LE(28), 1);
  assert.equal(dds.toString('ascii', 84, 88), 'DX10');
  assert.equal(dds.readUInt32LE(128), 28);
  const pixels = getDdsPayload(dds);
  assert.equal(pixels.length, width * height * 4);
  assert.equal(createHash('sha256').update(pixels).digest('hex'), sha256);
}

test('extracts Nubia Civics128 by BigData index as a decoded RGBA DDS', () => {
  const outputDir = makeOutputDir();
  execFileSync(process.execPath, [extractorPath, nubiaIconsPath, '2', outputDir]);
  assertNubiaDds(path.join(outputDir, 'NubiaScenario_Civics128.dds'), 128, 128,
    'd4f177279e85c3c09a5d22de996c8187d17cca9b795f17e41172164a9b9b6574');
});

for (const { name, index, width, height, hash } of [
  {
    name: 'NubiaScenario_Civics38', index: 6, width: 38, height: 38,
    hash: 'bd0584d03691a56d06874fc8411247efec43efb4389ae3d21dd25f6eaf7e8098',
  },
  {
    name: 'NubiaScenario_EventBG_General', index: 49, width: 552, height: 346,
    hash: 'd505cba3db82127119b0278a8e802268557dede153df6ab5a98b5c25bdc811a0',
  },
  {
    name: 'NubiaScenario_CivSymbols55', index: 61, width: 275, height: 55,
    hash: '2fb1aa6b2aad7e3235cf78b0a4c3facec5aece893161de68ac72b842b4e468dd',
  },
]) {
  test(`extracts packed UI texture ${name} by name`, () => {
    const result = extractTextureByName(nubiaIconsPath, `${name}.dds`, makeOutputDir());
    assert.equal(result.textureIndex, index);
    assertNubiaDds(result.outputPath, width, height, hash);
  });
}

test('extracts Cornea_AO at BigData index 0 with its original BC4 payload', () => {
  const outputDir = makeOutputDir();
  execFileSync(process.execPath, [extractorPath, blpPath, '0', outputDir]);

  const dds = readFile(path.join(outputDir, 'Cornea_AO.dds'));
  assert.equal(dds.toString('ascii', 0, 4), 'DDS ');
  assert.equal(dds.readUInt32LE(12), 128);
  assert.equal(dds.readUInt32LE(16), 128);
  assert.equal(dds.readUInt32LE(28), 6);
  assert.equal(dds.toString('ascii', 84, 88), 'DX10');
  assert.equal(dds.readUInt32LE(128), 80); // BC4_UNORM

  const payload = getDdsPayload(dds);
  const offset = 0x181c00;
  assert.equal(payload.length, 10920);
  assert.ok(payload.equals(readFile(blpPath).subarray(offset, offset + 10920)));
});

test('extracts aminatore_clothing_albedo at BigData index 4 with its original BC1 payload', () => {
  const outputDir = makeOutputDir();
  execFileSync(process.execPath, [extractorPath, blpPath, '4', outputDir]);

  const dds = readFile(path.join(outputDir, 'aminatore_clothing_albedo.dds'));
  assert.equal(dds.toString('ascii', 0, 4), 'DDS ');
  assert.equal(dds.readUInt32LE(12), 2048);
  assert.equal(dds.readUInt32LE(16), 2048);
  assert.equal(dds.readUInt32LE(20), 2_097_152);
  assert.equal(dds.readUInt32LE(28), 10);
  assert.equal(dds.toString('ascii', 84, 88), 'DX10');
  assert.equal(dds.readUInt32LE(128), 71); // BC1_UNORM

  const payload = getDdsPayload(dds);
  const offset = 0x1af400;
  assert.equal(payload.length, 2796200);
  assert.ok(payload.equals(readFile(blpPath).subarray(offset, offset + payload.length)));
});

test('extracts by name at the BigData index, not the texture array index', () => {
  const result = extractTextureByName(blpPath, 'AMANITORESKIN_TRANSLUCENCY.DDS', makeOutputDir());
  assert.equal(result.textureIndex, 2);
  assert.equal(path.basename(result.outputPath), 'amanitoreskin_translucency.dds');
  const payload = getDdsPayload(readFile(result.outputPath));
  const offset = 0x184800;
  assert.equal(payload.length, 0x2aaa8);
  assert.ok(payload.equals(readFile(blpPath).subarray(offset, offset + payload.length)));
});

test('extracts leader_filmgrain as R8 with the exact SDK payload', () => {
  const dds = runExactMatchExtractionTest(
    'workdir/assets/leader_amanitore.blp',
    'leader_filmgrain',
    'workdir/testdata/leader_filmgrain.dds',
  );
  assert.equal(dds.toString('ascii', 0, 4), 'DDS ');
  assert.equal(dds.readUInt32LE(12), 256);
  assert.equal(dds.readUInt32LE(16), 256);
  assert.equal(dds.readUInt32LE(20), 256);
  assert.equal(dds.readUInt32LE(28), 1);
  assert.equal(dds.toString('ascii', 84, 88), 'DX10');
  assert.equal(dds.readUInt32LE(128), 61); // R8_UNORM
});

test('extracts cornea_baseTexBaked with its original BC5 payload', async (t) => {
  const outputDir = makeOutputDir();
  execFileSync(process.execPath, [extractorPath, blpPath, '34', outputDir]);
  const extractedPath = path.join(outputDir, 'cornea_baseTexBaked.dds');
  const dds = readFile(extractedPath);
  assert.equal(dds.toString('ascii', 0, 4), 'DDS ');
  assert.equal(dds.readUInt32LE(12), 128);
  assert.equal(dds.readUInt32LE(16), 128);
  assert.equal(dds.readUInt32LE(28), 6);
  assert.equal(dds.toString('ascii', 84, 88), 'DX10');
  assert.equal(dds.readUInt32LE(128), 83); // BC5_UNORM

  const payload = getDdsPayload(dds);
  const offset = 0x1f85c00;
  assert.equal(payload.length, 21840);
  assert.ok(payload.equals(readFile(blpPath).subarray(offset, offset + payload.length)));

  await t.test('decoded red and green channels match the SDK within compression tolerance', (subtest) => {
    const ffmpeg = spawnSync('ffmpeg', ['-version']);
    if (ffmpeg.error && (ffmpeg.error as NodeJS.ErrnoException).code === 'ENOENT') {
      subtest.skip('FFmpeg is not installed');
      return;
    }
    assert.ifError(ffmpeg.error);
    assert.equal(ffmpeg.status, 0);

    const referencePath = path.join(projectRoot, 'workdir/testdata/cornea_baseTexBaked.dds');
    assert.ok(fs.existsSync(referencePath), `Missing fixture: ${referencePath}`);
    const decode = (file: string) => execFileSync('ffmpeg', [
      '-v', 'error', '-i', file, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', 'pipe:1',
    ]);
    const actual = decode(extractedPath);
    const reference = decode(referencePath);
    assert.equal(actual.length, 128 * 128 * 4);
    assert.equal(reference.length, actual.length);

    for (const [channel, name] of ['red', 'green'].entries()) {
      let squaredError = 0;
      for (let i = channel; i < actual.length; i += 4) {
        squaredError += (actual[i]! - reference[i]!) ** 2;
      }
      const psnr = 10 * Math.log10(255 ** 2 / (squaredError / (128 * 128)));
      assert.ok(psnr >= 40, `Expected ${name} PSNR ≥ 40 dB, got ${psnr.toFixed(2)} dB`);
    }
  });
});

// SHA-256 hashes of the uncompressed R8 top mip pixels in the SDK DDS files.
const sdkBc4References = [
  [36, 'cornean_baseTexBaked', 128, 128, 'bb84af9293e272bfb7823b7a0a0e75d49f63b1691a0fba906fe714a0d183b5b2'],
  [38, 'opac', 64, 64, 'b7562a53bf8a3ff78b6c90d6718331bc2501620aae04585182d1b6d3b0b5885f'],
] as const;

for (const [index, name, width, height, sdkTopMipHash] of sdkBc4References) {
  test(`extracts ${name} with pixels matching the SDK top mip`, (t) => {
    const outputDir = makeOutputDir();
    execFileSync(process.execPath, [extractorPath, blpPath, String(index), outputDir]);
    const extractedPath = path.join(outputDir, `${name}.dds`);
    const decoded = spawnSync('ffmpeg', [
      '-v', 'error', '-i', extractedPath, '-vf', 'format=rgba,extractplanes=r',
      '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
    ]);
    if (decoded.error && (decoded.error as NodeJS.ErrnoException).code === 'ENOENT') {
      t.skip('FFmpeg is not installed');
      return;
    }
    assert.ifError(decoded.error);
    assert.equal(decoded.status, 0, decoded.stderr.toString());
    assert.equal(decoded.stdout.length, width * height);
    assert.equal(createHash('sha256').update(decoded.stdout).digest('hex'), sdkTopMipHash);
  });
}

test('extracts the remaining Amanitore textures with their original payloads', async (t) => {
  const blp = readFile(blpPath);
  const bigDataOffset = 0xba800;
  const textures = [
    // BigData index, stored name, relative payload offset, length, width, height, DXGI format, mips.
    [6, 'aminatore_clothing_anisotropicrotation', 0x39f800, 0x2aaa8, 512, 512, 71, 8],
    [8, 'aminatore_clothing_anisotropy', 0x3ca400, 0xaaaa8, 1024, 1024, 71, 9],
    [10, 'aminatore_clothing_ao', 0x475000, 0x2aaaa8, 2048, 2048, 80, 10],
    [12, 'aminatore_clothing_fuzz', 0x71fc00, 0x2aaaa8, 2048, 2048, 80, 10],
    [14, 'aminatore_clothing_gloss', 0x9ca800, 0x2aaaa8, 2048, 2048, 80, 10],
    [16, 'aminatore_clothing_metalness', 0xc75400, 0xaaaa8, 1024, 1024, 80, 9],
    [18, 'aminatore_clothing_normal', 0xd20000, 0x555550, 2048, 2048, 83, 10],
    [20, 'aminatore_clothing_translucency', 0x1275600, 0xaaaa8, 1024, 1024, 80, 9],
    [22, 'aminatore_skin_AO2', 0x1320200, 0xaaaa8, 1024, 1024, 80, 9],
    [24, 'aminatore_skin_Base', 0x13cae00, 0x2aaaa8, 2048, 2048, 71, 10],
    [26, 'aminatore_skin_blur', 0x1675a00, 0x2aaa8, 512, 512, 80, 8],
    [28, 'aminatore_skin_fuzz', 0x16a0600, 0x2aaa8, 512, 512, 80, 8],
    [30, 'aminatore_skin_gloss', 0x16cb200, 0x2aaaa8, 2048, 2048, 80, 10],
    [32, 'aminatore_skin_normal', 0x1975e00, 0x555550, 2048, 2048, 83, 10],
    [36, 'cornean_baseTexBaked', 0x1ed0a00, 0x2aa8, 128, 128, 80, 6],
    [38, 'opac', 0x1ee3600, 0xaa8, 64, 64, 80, 5],
  ] as const;
  const outputDir = makeOutputDir();

  for (const [index, name, offset, length, width, height, format, mips] of textures) {
    await t.test(`${index}: ${name}`, () => {
      execFileSync(process.execPath, [extractorPath, blpPath, String(index), outputDir]);
      const dds = readFile(path.join(outputDir, `${name}.dds`));
      assert.equal(dds.toString('ascii', 0, 4), 'DDS ');
      assert.equal(dds.readUInt32LE(12), height);
      assert.equal(dds.readUInt32LE(16), width);
      assert.equal(dds.readUInt32LE(28), mips);
      assert.equal(dds.toString('ascii', 84, 88), 'DX10');
      assert.equal(dds.readUInt32LE(128), format);

      const payload = getDdsPayload(dds);
      const start = bigDataOffset + offset;
      assert.equal(payload.length, length);
      assert.ok(payload.equals(blp.subarray(start, start + length)), 'Payload differs from the archive');
    });
  }
});

test('extracts all 21 Leader Texture Entry blobs by index', async (t) => {
  const outputDir = makeOutputDir();
  const blp = readFile(blpPath);
  const blobs = [
    [1, 0x30aa800],
    [3, 0x30aaa00],
    [5, 0x30aac00],
    [7, 0x30aae00],
    [9, 0x30ab000],
    [11, 0x30ab200],
    [13, 0x30ab400],
    [15, 0x30ab600],
    [17, 0x30ab800],
    [19, 0x30aba00],
    [21, 0x30abc00],
    [23, 0x30abe00],
    [25, 0x30ac000],
    [27, 0x30ac200],
    [29, 0x30ac400],
    [31, 0x30ac600],
    [33, 0x30ac800],
    [35, 0x30aca00],
    [37, 0x30acc00],
    [39, 0x30ad000],
    [41, 0x30ace00],
  ] as const;

  for (const [index, offset] of blobs) {
    await t.test(`extracts index ${index} as a raw 32-byte blob`, () => {
      execFileSync(process.execPath, [extractorPath, blpPath, String(index), outputDir]);
      const blob = readFile(path.join(outputDir, `blob_${index}.bin`));
      assert.equal(blob.length, 32);
      assert.deepEqual(blob, blp.subarray(offset, offset + 32));
    });
  }

  assert.deepEqual(
    fs.readdirSync(outputDir).sort(),
    blobs.map(([index]) => `blob_${index}.bin`).sort(),
  );
});

for (const [index, name, offset, size] of [
  [42, 'Neutral_Idle', 0x2982600, 0xf00cc],
  [43, 'Happy_Idle', 0x25a7a00, 0x8c534],
  [44, 'UnHappy_Idle', 0x2d31800, 0x8abb4],
  [45, 'UnHappy_NegativeA', 0x2dbc400, 0x943c0],
  [46, 'UnHappy_PositiveA', 0x2e50800, 0x6f400],
  [47, 'Enraged', 0x2393c00, 0xb725c],
  [48, 'UnHappy_Trans_Neutral', 0x2ebfc00, 0xaa5a8],
  [49, 'Happy_Trans_Neutral', 0x2790000, 0xb7280],
  [50, 'Neutral_Trans_Happy', 0x2bbac00, 0xba0cc],
  [51, 'Neutral_NegativeA', 0x2a72800, 0xa4f58],
  [52, 'Neutral_PositiveA', 0x2b17800, 0xa334c],
  [53, 'Neutral_Trans_Unhappy', 0x2c74e00, 0xbc920],
  [54, 'Happy_NegativeA', 0x2634000, 0xa50b0],
  [55, 'Happy_PositiveA', 0x26d9200, 0xb6c08],
  [56, 'First Meet', 0x244b000, 0x15c820],
  [57, 'DeclareWarFromHuman', 0x20e3800, 0x15cd78],
  [58, 'Kudos', 0x2847400, 0x13b1f8],
  [59, 'Warning', 0x2f6a200, 0x1404c0],
  [60, 'DeclareWarFromAI', 0x1f9ea00, 0x144ca4],
  [61, 'Defeat', 0x2240600, 0x153574],
] as const) {
  test(`extracts Amanitore animation ${index}: ${name} as unchanged FGX`, () => {
    const outputDir = makeOutputDir();
    execFileSync(process.execPath, [extractorPath, blpPath, String(index), outputDir]);

    const fileName = `animation_${index}.fgx`;
    assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
    const animation = readFile(path.join(outputDir, fileName));
    assert.equal(animation.length, size);
    assert.deepEqual(animation, readFile(blpPath).subarray(offset, offset + size));
    assert.equal(animation.toString('hex', 0, 16), 'e59b495e6f631f141e13eba990beedc4');
    assert.equal(animation.readUInt32LE(0x24), size);
    assert.ok(animation.includes(`LEAD_NUBI_Amanitore_${name}.fgx\0`));
  });
}

test('extracts Leader Hair Control Points as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '62', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 62: Leader Hair Control Points$/m);

  const fileName = 'structured_buffer_62.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x37bf000;
  const size = 38_484 * 100;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts the LEAD_NUBI_Amanitore index buffer unchanged', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '63', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^IndexBuffer 63: LEAD_NUBI_Amanitore$/m);

  const fileName = 'index_buffer_63.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x112c00;
  const size = 227_094 * 2;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore AdjacencyGraph 64 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '64', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 64: AdjacencyGraph$/m);

  const fileName = 'structured_buffer_64.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x30ad200;
  const size = 174_514 * 8;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore SkinnedVB 65 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '65', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 65: SkinnedVB$/m);

  const fileName = 'structured_buffer_65.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x3202000;
  const size = 29_986 * 80;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore AuxVertData 66 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '66', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 66: AuxVertData$/m);

  const fileName = 'structured_buffer_66.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x344bc00;
  const size = 29_986 * 36;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore ResultVB 67 from the start of BigData', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '67', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^VertexBuffer 67: ResultVB$/m);

  const fileName = 'vertex_buffer_67.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0xba800;
  const size = 29_986 * 8;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore AdjacencyGraph 68 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '68', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 68: AdjacencyGraph$/m);

  const fileName = 'structured_buffer_68.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x3553600;
  const size = 80_818 * 8;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore SkinnedVB 69 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '69', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 69: SkinnedVB$/m);

  const fileName = 'structured_buffer_69.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x35f1400;
  const size = 12_592 * 80;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore AuxVertData 70 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '70', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 70: AuxVertData$/m);

  const fileName = 'structured_buffer_70.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x36e7400;
  const size = 12_592 * 36;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore ResultVB 71 as an unchanged vertex buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '71', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^VertexBuffer 71: ResultVB$/m);

  const fileName = 'vertex_buffer_71.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0xf5200;
  const size = 12_592 * 8;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore AdjacencyGraph 72 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '72', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 72: AdjacencyGraph$/m);

  const fileName = 'structured_buffer_72.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x3756000;
  const size = 16_876 * 8;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore SkinnedVB 73 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '73', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 73: SkinnedVB$/m);

  const fileName = 'structured_buffer_73.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x3777000;
  const size = 2_536 * 80;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore AuxVertData 74 as an unchanged structured buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '74', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^StructuredBuffer 74: AuxVertData$/m);

  const fileName = 'structured_buffer_74.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x37a8a00;
  const size = 2_536 * 36;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

test('extracts Amanitore ResultVB 75 as an unchanged vertex buffer', () => {
  const outputDir = makeOutputDir();
  const stdout = execFileSync(process.execPath, [extractorPath, blpPath, '75', outputDir], { encoding: 'utf8' });
  assert.match(stdout, /^VertexBuffer 75: ResultVB$/m);

  const fileName = 'vertex_buffer_75.bin';
  assert.deepEqual(fs.readdirSync(outputDir), [fileName]);
  const buffer = readFile(path.join(outputDir, fileName));
  const offset = 0x10dc00;
  const size = 2_536 * 8;
  assert.equal(buffer.length, size);
  assert.deepEqual(buffer, readFile(blpPath).subarray(offset, offset + size));
});

// test('extracts SV_TerrainMountain_Tundra_FOW_06 payload as exact match', () => {
//   runExactMatchExtractionTest(
//     'workdir/assets/strategicview_terrainsprites.blp',
//     'SV_TerrainMountain_Tundra_FOW_06',
//     'workdir/testdata/SV_TerrainMountain_Tundra_FOW_06.dds',
//   );
// });

// test('extracts SV_TerrainHexGrasslands_Color payload as exact match', () => {
//   runExactMatchExtractionTest(
//     'workdir/assets/strategicview_terraintypes.blp',
//     'SV_TerrainHexGrasslands_Color',
//     'workdir/testdata/SV_TerrainHexGrasslands_Color.dds',
//   );
// });
