import fs from 'node:fs';
import path from 'node:path';
import { applyCombinedPreset, generateCombined, identifyRom } from '../src/core';
import { createFuseEngine } from '../src/engines/fuse';
import { checkTrueMapBeatability } from '../src/engines/fuse/trueMap';

const romPath = process.argv[2]!;
const outputDir = process.argv[3]!;
const firstSeed = Number(process.argv[4] ?? 242753418);
const maxAttempts = Number(process.argv[5] ?? 100);
const rom = new Uint8Array(fs.readFileSync(romPath));
const identity = identifyRom(rom);
if (!identity.isCleanUsa) throw new Error(`Input ROM is not clean USA: ${identity.warnings.join(' ')}`);

const fuse = await createFuseEngine({
  bundleText: fs.readFileSync(path.resolve('vendor/fuse/aosrando-opt-bundle.js'), 'utf8'),
});
const baseline = applyCombinedPreset('TrueMapBeginner');
baseline.trueMap = false;
baseline.trueMapMode = 'off';
baseline.fuse.seed = firstSeed;
const vanillaResult = await fuse.generate({
  rom,
  settings: { ...baseline.fuse, options: { ...baseline.fuse.options, area: 'Vanilla' } },
});
const vanillaCheck = checkTrueMapBeatability(rom, vanillaResult.rom, fuse.logicModel(), baseline.fuse);
console.log('vanilla topology control:', vanillaCheck);
for (let offset = 0; offset < maxAttempts; offset++) {
  const seed = firstSeed + offset;
  if (seed > 2147483647) throw new Error('Seed search exceeded Fuse’s signed 32-bit limit.');
  const settings = applyCombinedPreset('TrueMapBeginner');
  settings.fuse.seed = seed;
  const result = await generateCombined(
    rom,
    settings,
    { fuse, qol: { patch: (input) => input } },
    { presetId: 'TrueMapBeginner' },
  );
  const verdict = /^Progression check: (.+)$/m.exec(result.spoiler)?.[1] ?? 'missing';
  console.log(`seed=${seed} ${verdict}`);
  if (verdict !== 'clear') continue;

  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, result.filename), result.rom);
  fs.writeFileSync(path.join(outputDir, `aosrand_${seed}_spoiler.txt`), result.spoiler);
  console.log(`Saved ${result.filename} and spoiler under ${outputDir}`);
  console.log(result.warnings.length ? result.warnings.join('\n') : 'No warnings');
  break;
}
