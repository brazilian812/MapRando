import type { Bytes } from '../engines/types';

// USA ROM offset of DamagePlayer (GBA address 0x08021654).
const DAMAGE_PLAYER_OFFSET = 0x21654;
const ORIGINAL_ENTRY = [
  0xf0, 0xb5, 0x4f, 0x46, 0x46, 0x46, 0xc0, 0xb4, 0x07, 0x1c, 0x00, 0x20, 0x81, 0x46, 0x1d, 0x49,
] as const;
const RETURN_THUMB = [0x70, 0x47] as const;

export class NoDamagePatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NoDamagePatchError';
  }
}

export function applyNoDamagePatch(rom: Bytes): Bytes {
  if (DAMAGE_PLAYER_OFFSET + ORIGINAL_ENTRY.length > rom.length) {
    throw new NoDamagePatchError('The ROM is too small to contain the USA DamagePlayer routine.');
  }

  const entry = rom.subarray(DAMAGE_PLAYER_OFFSET, DAMAGE_PLAYER_OFFSET + ORIGINAL_ENTRY.length);
  const patchedAlready = entry[0] === RETURN_THUMB[0] && entry[1] === RETURN_THUMB[1];
  const signatureMatches = ORIGINAL_ENTRY.every((byte, i) =>
    entry[i] === (patchedAlready && i < RETURN_THUMB.length ? RETURN_THUMB[i] : byte),
  );
  if (!signatureMatches) {
    throw new NoDamagePatchError(
      'The USA DamagePlayer routine entry does not match the expected code. Normal-hit protection was not applied.',
    );
  }
  if (patchedAlready) return rom;

  const out = rom.slice();
  out[DAMAGE_PLAYER_OFFSET] = RETURN_THUMB[0];
  out[DAMAGE_PLAYER_OFFSET + 1] = RETURN_THUMB[1];
  return out;
}
