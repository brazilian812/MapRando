import { describe, expect, it } from 'vitest';
import { applyNoDamagePatch, NoDamagePatchError } from '../src/core/noDamage';

const DAMAGE_PLAYER_OFFSET = 0x21654;
const DAMAGE_PLAYER_ENTRY = [
  0xf0, 0xb5, 0x4f, 0x46, 0x46, 0x46, 0xc0, 0xb4, 0x07, 0x1c, 0x00, 0x20, 0x81, 0x46, 0x1d, 0x49,
];

describe('normal-hit protection patch', () => {
  it('replaces only the verified DamagePlayer entry and leaves the input unchanged', () => {
    const rom = new Uint8Array(0x800000);
    rom.set(DAMAGE_PLAYER_ENTRY, DAMAGE_PLAYER_OFFSET);
    const result = applyNoDamagePatch(rom);

    expect([...result.slice(DAMAGE_PLAYER_OFFSET, DAMAGE_PLAYER_OFFSET + 3)]).toEqual([0x70, 0x47, 0x4f]);
    expect([...rom.slice(DAMAGE_PLAYER_OFFSET, DAMAGE_PLAYER_OFFSET + 3)]).toEqual(DAMAGE_PLAYER_ENTRY.slice(0, 3));
  });

  it('is idempotent and refuses unexpected code at the patch site', () => {
    const alreadyPatched = new Uint8Array(0x800000);
    alreadyPatched.set(DAMAGE_PLAYER_ENTRY, DAMAGE_PLAYER_OFFSET);
    alreadyPatched[DAMAGE_PLAYER_OFFSET] = 0x70;
    alreadyPatched[DAMAGE_PLAYER_OFFSET + 1] = 0x47;
    expect(applyNoDamagePatch(alreadyPatched)).toBe(alreadyPatched);

    const unknown = new Uint8Array(0x800000);
    unknown.set(DAMAGE_PLAYER_ENTRY, DAMAGE_PLAYER_OFFSET);
    unknown[DAMAGE_PLAYER_OFFSET + DAMAGE_PLAYER_ENTRY.length - 1] ^= 0xff;
    expect(() => applyNoDamagePatch(unknown)).toThrow(NoDamagePatchError);
  });
});
