import fs from 'node:fs';
import path from 'node:path';
import { applyCombinedPreset, generateCombined, identifyRom, timestampCombinedResult } from '../src/core';
import { createFuseEngine } from '../src/engines/fuse';
import { buildTrueMapPreview, findTrueMapTransitionPairs } from '../src/engines/fuse/trueMap';

const romPath = process.argv[2]!;
const outputDir = process.argv[3]!;
const seed = Number(process.argv[4] ?? 242753417);
if (!Number.isInteger(seed) || seed < -2147483648 || seed > 2147483647) {
  throw new Error(`Seed must be a signed 32-bit integer; received ${process.argv[4]}.`);
}
const rom = new Uint8Array(fs.readFileSync(romPath));
const identity = identifyRom(rom);
if (!identity.isCleanUsa) throw new Error(`Input ROM is not clean USA: ${identity.warnings.join(' ')}`);

const fuse = await createFuseEngine({
  bundleText: fs.readFileSync(path.resolve('vendor/fuse/aosrando-opt-bundle.js'), 'utf8'),
});
const rooms = [...new Set([
  ...buildTrueMapPreview(rom).reachable,
  0x0851fd70,
  0x0851fb98,
  0x085209b8,
  0x08517790,
])];
const entities = new Set<number>();
const readInputU16 = (offset: number) => rom[offset]! | (rom[offset + 1]! << 8);
const readInputU32 = (offset: number) =>
  (rom[offset]! | (rom[offset + 1]! << 8) | (rom[offset + 2]! << 16) | (rom[offset + 3]! << 24)) >>> 0;
for (const room of rooms) {
  const entityOffset = readInputU32(room - 0x08000000 + 20) - 0x08000000;
  for (let i = 0; i < 2048 && entityOffset + 12 * i + 12 <= rom.length; i++) {
    const offset = entityOffset + 12 * i;
    if (readInputU16(offset) === 0x7fff && readInputU16(offset + 2) === 0x7fff) break;
    entities.add(offset + 0x08000000);
  }
}
const logicModel = fuse.logicModel();
console.log('Unmapped Fuse locations:', logicModel.locations
  .filter((location) => !entities.has(location.entityAddress))
  .map(({ id, entityAddress, label }) => `${id} @ 0x${entityAddress.toString(16)} ${label}`)
  .join(' | ') || 'none');
const settings = applyCombinedPreset('TrueMapBeginner');
settings.fuse.seed = seed;
const result = timestampCombinedResult(await generateCombined(
  rom,
  settings,
  { fuse, qol: { patch: (input) => input } },
  { presetId: 'TrueMapBeginner' },
));
const pairs = findTrueMapTransitionPairs(rom);
const originalArea = (room: number) => roomArea(rom, room);
let verifiedIntraAreaChanges = 0;
for (const pair of pairs) {
  const firstArea = originalArea(pair.first.room);
  const secondArea = originalArea(pair.second.room);
  const fixed = pair.orientation === 'vertical' || firstArea !== secondArea;
  const firstDestination = readU32(result.rom, pair.first.offset);
  const secondDestination = readU32(result.rom, pair.second.offset);
  if (fixed) {
    if (firstDestination !== pair.first.destination || secondDestination !== pair.second.destination) {
      throw new Error('The generated map changed a vertical or cross-area transition.');
    }
  } else if (firstDestination !== pair.first.destination) {
    if (roomArea(result.rom, firstDestination) !== firstArea) {
      throw new Error('The generated map moved a room transition across an area boundary.');
    }
    verifiedIntraAreaChanges++;
  }
}
if (verifiedIntraAreaChanges === 0) {
  throw new Error('The selected seed produced no verifiable within-area room changes.');
}
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, result.filename), result.rom);
fs.writeFileSync(path.join(outputDir, result.filename.replace(/\.gba$/i, '_spoiler.txt')), result.spoiler);
console.log(`Generated ${result.filename}, ${result.rom.length} bytes`);
console.log(`Verified ${verifiedIntraAreaChanges} changed within-area reciprocal transitions; vertical and cross-area transitions stayed fixed.`);
console.log(result.warnings.length ? result.warnings.join('\n') : 'No warnings');
console.log(result.spoiler.split('\n').filter((line) => /Map rando:|Progression check:|Progression items collected|not reached/.test(line)).join('\n'));

function roomArea(rom: Uint8Array, room: number): number {
  const base = 0x08000000;
  const roomOffset = room - base;
  const rawPosition = readU16(rom, roomOffset + 34);
  const x = rawPosition & 0x7f;
  const y = (rawPosition >>> 7) & 0x7f;
  return readU16(rom, 0x08116650 - base + 2 * (x + 64 * y)) >>> 6;
}

function readU16(rom: Uint8Array, offset: number): number {
  return rom[offset]! | (rom[offset + 1]! << 8);
}

function readU32(rom: Uint8Array, offset: number): number {
  return (rom[offset]! | (rom[offset + 1]! << 8) | (rom[offset + 2]! << 16) | (rom[offset + 3]! << 24)) >>> 0;
}
