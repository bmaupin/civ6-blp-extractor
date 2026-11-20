/**
 * Regression tests for listing assets and extracting DDS payloads from Civ 6 BLP files.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractTextureByName } from '../extract-primary-texture.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const outputDir = '/tmp/civ6-blp-extractor/test-output';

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

  const result = extractTextureByName(sourceBlpPath, textureName, outputDir);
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
}

test('lists all 76 BigData assets in leader_amanitore.blp', () => {
  const blpPath = path.join(projectRoot, 'workdir/assets/leader_amanitore.blp');
  assert.ok(fs.existsSync(blpPath), `Missing fixture: ${blpPath}`);

  const stdout = execFileSync(
    process.execPath,
    [path.join(projectRoot, 'extract-primary-texture.ts'), blpPath, '--list'],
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
