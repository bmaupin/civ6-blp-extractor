import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const scratchDir = path.join(root, 'workdir/tmp');
const builder = path.join(root, 'build-blp.ts');
const extractor = path.join(root, 'extract-texture.ts');
const source = path.join(root, 'workdir/assets/leader_amanitore.blp');

function makeWorkspace() {
  fs.mkdirSync(scratchDir, { recursive: true });
  const workspace = fs.mkdtempSync(path.join(scratchDir, 'test-build-blp-'));
  const input = path.join(workspace, 'input');
  const output = path.join(workspace, 'texture.blp');
  fs.mkdirSync(input);
  return { workspace, input, output };
}

function run(script: string, ...args: string[]): string {
  return execFileSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

function assertBuildFails(input: string, output: string, message: RegExp): void {
  const result = spawnSync(process.execPath, [builder, input, output], { encoding: 'utf8' });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
}

test('builds a one-texture BLP that round-trips the original Amanitore DDS', () => {
  const { workspace, input, output } = makeWorkspace();
  run(extractor, source, '0', input);
  const original = fs.readFileSync(path.join(input, 'Cornea_AO.dds'));
  run(builder, input, output);

  const listing = run(extractor, output, '--list');
  assert.match(listing, /BigData count: 1\n/);
  assert.deepEqual(listing.split('BigData assets:\n')[1]?.trim(), '0: [Texture] Cornea_AO');

  const extracted = path.join(workspace, 'extracted');
  run(extractor, output, '0', extracted);
  assert.deepEqual(fs.readFileSync(path.join(extracted, 'Cornea_AO.dds')), original);

  const built = fs.readFileSync(output);
  assertBuildFails(input, output, /EEXIST/);
  assert.deepEqual(fs.readFileSync(output), built);
});

test('rejects empty and multi-file directories without writing output', () => {
  const { input, output } = makeWorkspace();
  assertBuildFails(input, output, /exactly one DDS file/);
  fs.writeFileSync(path.join(input, 'first.dds'), '');
  fs.writeFileSync(path.join(input, 'second.dds'), '');
  assertBuildFails(input, output, /exactly one DDS file/);
  assert.equal(fs.existsSync(output), false);
});

test('rejects invalid, unsupported and truncated DDS files without writing output', () => {
  const { input, output } = makeWorkspace();
  run(extractor, source, '0', input);
  const file = path.join(input, 'Cornea_AO.dds');
  const original = fs.readFileSync(file);

  for (const [offset, value, message] of [
    [84, 0, /DX10 header/],
    [136, 4, /single 2D DDS texture/],
    [140, 2, /single 2D DDS texture/],
    [128, 0, /Unsupported DDS DXGI format/],
    [28, 9, /Invalid DDS dimensions or mip count/],
  ] as const) {
    const invalid = Buffer.from(original);
    invalid.writeUInt32LE(value, offset);
    fs.writeFileSync(file, invalid);
    assertBuildFails(input, output, message);
    assert.equal(fs.existsSync(output), false);
  }

  fs.writeFileSync(file, original.subarray(0, -1));
  assertBuildFails(input, output, /Invalid DDS payload length/);
  assert.equal(fs.existsSync(output), false);
});
