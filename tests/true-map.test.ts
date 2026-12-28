import { describe, expect, it } from 'vitest';
import { applyTrueMapWrites, findTrueMapTransitionPairs, trueMapRandomize } from '../src/engines/fuse/trueMap';

describe('consistent true map rando', () => {
  it('keeps every shuffled transition reciprocal in a synthetic world', () => {
    const world = buildWorld();
    const before = findTrueMapTransitionPairs(world);
    expect(before.filter((pair) => pair.orientation === 'horizontal')).toHaveLength(4);
    expect(before.filter((pair) => pair.orientation === 'vertical')).toHaveLength(3);
    expect(before.some((pair) => pair.first.room === 0x0850EF9C || pair.second.room === 0x0850EF9C)).toBe(true);
    expect(findTrueMapTransitionPairs(world, true).some(
      (pair) => pair.first.room === 0x0850EF9C || pair.second.room === 0x0850EF9C,
    )).toBe(true);

    const result = trueMapRandomize(world, 424242);
    expect(result.pairCount).toBe(before.length);
    expect(result.preview.rooms.length).toBeGreaterThan(0);
    expect(result.preview.edges.length).toBeGreaterThan(before.length);
    for (const room of new Set(before.flatMap((pair) => [pair.first.room, pair.second.room]))) {
      expect(result.preview.reachable).toContain(room);
    }

    let changed = 0;
    for (const pair of before) {
      const destination = readU32(result.rom, pair.first.offset);
      if (destination !== pair.first.destination) changed++;
      expect(destination).not.toBe(0);
      const destinationPair = before.find((candidate) =>
        candidate.orientation === pair.orientation && candidate.second.room === destination &&
        result.rom.slice(pair.first.offset + 6, pair.first.offset + 14).every(
          (value, i) => value === world[candidate.first.offset + 6 + i],
        ),
      );
      expect(destinationPair).toBeDefined();
      expect(result.rom.slice(pair.first.offset + 6, pair.first.offset + 14)).toEqual(
        world.slice(destinationPair!.first.offset + 6, destinationPair!.first.offset + 14),
      );
      expect(readU32(result.rom, destinationPair!.second.offset)).toBe(pair.first.room);
      expect(result.rom.slice(destinationPair!.second.offset + 6, destinationPair!.second.offset + 14)).toEqual(
        world.slice(pair.second.offset + 6, pair.second.offset + 14),
      );
      expect(result.rom[pair.first.offset + 4]).toBe(world[pair.first.offset + 4]);
      expect(result.rom[pair.first.offset + 5]).toBe(world[pair.first.offset + 5]);
    }
    expect(changed).toBeGreaterThan(0);
  });

  it('is deterministic and does not mutate the input ROM', () => {
    const world = buildWorld();
    const input = world.slice();
    const a = trueMapRandomize(world, 99);
    const b = trueMapRandomize(world, 99);
    expect(Buffer.from(a.rom.buffer, a.rom.byteOffset, a.rom.byteLength).equals(
      Buffer.from(b.rom.buffer, b.rom.byteOffset, b.rom.byteLength),
    )).toBe(true);
    expect(Buffer.from(world.buffer, world.byteOffset, world.byteLength).equals(
      Buffer.from(input.buffer, input.byteOffset, input.byteLength),
    )).toBe(true);
  });

  it('can reapply every shuffled door write after another stage', () => {
    const world = buildWorld();
    const result = trueMapRandomize(world, 424242);
    expect(result.writes.length).toBeGreaterThan(0);

    const overwritten = world.slice();
    for (const write of result.writes) {
      writeU32(overwritten, write.offset, 0);
    }
    const reapplied = applyTrueMapWrites(overwritten, result.writes);

    for (const write of result.writes) {
      expect(readU32(reapplied, write.offset)).toBe(write.destination);
      expect(reapplied.slice(write.offset + 6, write.offset + 14)).toEqual(write.extras);
    }
  });

  it('leaves protected opening-room transitions unchanged', () => {
    const world = buildOpeningWorld();
    const result = trueMapRandomize(world, 424242);

    expect(result.pairCount).toBe(0);
    expect(result.shuffledPairCount).toBe(0);
    expect(result.writes).toHaveLength(0);
  });

  it('does not shuffle a transition from a protected opening room into the shuffled map', () => {
    const world = buildWorld();
    const rootDoor = findTrueMapTransitionPairs(world, true).find(
      (pair) => pair.first.room === 0x0850EF9C || pair.second.room === 0x0850EF9C,
    )!;
    const result = trueMapRandomize(world, 424242);

    expect(readU32(result.rom, rootDoor.first.offset)).toBe(rootDoor.first.destination);
    expect(readU32(result.rom, rootDoor.second.offset)).toBe(rootDoor.second.destination);
  });

  it('never shuffles vertical transitions or transitions in protected opening rooms', () => {
    const world = buildWorld();
    const before = findTrueMapTransitionPairs(world);
    const result = trueMapRandomize(world, 424242);

    for (const pair of before) {
      if (pair.orientation === 'vertical') {
        expect(readU32(result.rom, pair.first.offset)).toBe(pair.first.destination);
        expect(readU32(result.rom, pair.second.offset)).toBe(pair.second.destination);
      }
    }
  });

  it('shuffles horizontal room connections within each area without moving area boundaries', () => {
    const world = buildAreaWorld();
    const before = findTrueMapTransitionPairs(world);
    const crossArea = before.find((pair) => roomArea(world, pair.first.room) !== roomArea(world, pair.second.room))!;
    const result = trueMapRandomize(world, 424242, false, 'area');

    expect(result.shuffledPairCount).toBeGreaterThan(0);
    expect(readU32(result.rom, crossArea.first.offset)).toBe(crossArea.first.destination);
    expect(readU32(result.rom, crossArea.second.offset)).toBe(crossArea.second.destination);

    for (const pair of before) {
      const sourceArea = roomArea(world, pair.first.room);
      const destinationArea = roomArea(world, pair.second.room);
      const destination = readU32(result.rom, pair.first.offset);
      if (sourceArea !== destinationArea) {
        expect(destination).toBe(pair.first.destination);
        continue;
      }
      if (destination !== pair.first.destination) {
        expect(roomArea(result.rom, pair.first.room)).toBe(roomArea(result.rom, destination));
      }
    }
  });
});

function buildWorld(): Uint8Array {
  const rom = new Uint8Array(0x800000);
  const GBA = 0x08000000;
  const rooms = [0x0850EF9C, 0x08510000, 0x08511000, 0x08512000, 0x08513000, 0x08514000];
  const off = (address: number) => address - GBA;
  const layers = 0x08100000;

  for (let i = 0; i < 3; i++) {
    writeU16(rom, off(layers) + i * 12 + 4, 256);
    writeU16(rom, off(layers) + i * 12 + 6, 176);
  }
  for (let i = 0; i < rooms.length; i++) {
    const roomOff = off(rooms[i]!);
    writeU32(rom, roomOff + 8, layers);
    writeU32(rom, roomOff + 24, rooms[i]! + 0x100);
  }

  const doorCounts = [1, 3, 4, 1, 1, 2];
  doorCounts[3] = 2;
  doorCounts[4] = 2;
  doorCounts.forEach((count, i) => writeU16(rom, off(rooms[i]!) + 28, count));
  const door = (roomIndex: number, index: number, destination: number, x: number, y: number) => {
    const record = off(rooms[roomIndex]!) + 0x100 + 16 * index;
    writeU32(rom, record, rooms[destination]!);
    rom[record + 4] = x & 0xff;
    rom[record + 5] = y & 0xff;
    for (let i = 6; i < 14; i++) rom[record + i] = (roomIndex * 32 + index * 8 + i) & 0xff;
  };
  door(0, 0, 1, 0xff, 0);
  door(1, 0, 0, 1, 0);
  door(1, 1, 2, 0xff, 1);
  door(2, 0, 1, 1, 1);
  door(2, 1, 3, 0xff, 2);
  door(3, 0, 2, 1, 2);
  door(1, 2, 4, 0, 0xff);
  door(4, 0, 1, 0, 1);
  door(2, 2, 5, 0, 0xff);
  door(2, 3, 5, 0, 0xff);
  door(5, 0, 2, 0, 1);
  door(5, 1, 2, 0, 1);
  door(3, 1, 4, 0xff, 2);
  door(4, 1, 3, 1, 2);
  return rom;
}

function buildOpeningWorld(): Uint8Array {
  const rom = new Uint8Array(0x800000);
  const GBA = 0x08000000;
  const rooms = [0x0850EF9C, 0x0850F15C, 0x0850F0B4];
  const off = (address: number) => address - GBA;
  const layers = 0x08100000;

  for (let i = 0; i < 3; i++) {
    writeU16(rom, off(layers) + i * 12 + 4, 256);
    writeU16(rom, off(layers) + i * 12 + 6, 176);
  }
  for (const address of rooms) {
    const roomOff = off(address);
    writeU32(rom, roomOff + 8, layers);
    writeU32(rom, roomOff + 24, address + 0x100);
  }
  writeU16(rom, off(rooms[0]!) + 28, 1);
  writeU16(rom, off(rooms[1]!) + 28, 2);
  writeU16(rom, off(rooms[2]!) + 28, 1);

  const door = (roomIndex: number, index: number, destination: number, x: number) => {
    const record = off(rooms[roomIndex]!) + 0x100 + 16 * index;
    writeU32(rom, record, rooms[destination]!);
    rom[record + 4] = x & 0xff;
  };
  door(0, 0, 1, 0xff);
  door(1, 0, 0, 1);
  door(1, 1, 2, 0xff);
  door(2, 0, 1, 1);
  return rom;
}

function buildAreaWorld(): Uint8Array {
  const rom = new Uint8Array(0x800000);
  const GBA = 0x08000000;
  const areaMap = 0x08116650 - GBA;
  const rooms = [
    0x0850EF9C, 0x08510000, 0x08511000, 0x08512000, 0x08513000,
    0x08514000, 0x08515000, 0x08516000, 0x08517000,
  ];
  const off = (address: number) => address - GBA;
  const layers = 0x08100000;
  for (let i = 0; i < 3; i++) {
    writeU16(rom, off(layers) + i * 12 + 4, 224);
    writeU16(rom, off(layers) + i * 12 + 6, 176);
  }
  for (let i = 0; i < rooms.length; i++) {
    const roomOffset = off(rooms[i]!);
    writeU32(rom, roomOffset + 8, layers);
    writeU32(rom, roomOffset + 24, rooms[i]! + 0x100);
    writeU16(rom, roomOffset + 34, i);
    writeU16(rom, areaMap + 2 * i, (i >= 4 ? 1 : 0) << 6);
  }
  const doorCounts = rooms.map((_, i) => Number(i > 0) + Number(i < rooms.length - 1));
  doorCounts.forEach((count, i) => writeU16(rom, off(rooms[i]!) + 28, count));
  for (let i = 0; i < rooms.length - 1; i++) {
    const leftDoor = off(rooms[i]!) + 0x100 + (i > 0 ? 16 : 0);
    const rightDoor = off(rooms[i + 1]!) + 0x100;
    writeU32(rom, leftDoor, rooms[i + 1]!);
    rom[leftDoor + 4] = 0xff;
    for (let j = 6; j < 14; j++) rom[leftDoor + j] = (i * 16 + j) & 0xff;
    writeU32(rom, rightDoor, rooms[i]!);
    rom[rightDoor + 4] = 1;
    for (let j = 6; j < 14; j++) rom[rightDoor + j] = (i * 16 + j + 8) & 0xff;
  }
  return rom;
}

function roomArea(rom: Uint8Array, room: number): number {
  const GBA = 0x08000000;
  const areaMap = 0x08116650 - GBA;
  const roomOffset = room - GBA;
  const position = readU16(rom, roomOffset + 34);
  const x = position & 0x7f;
  const y = (position >>> 7) & 0x7f;
  return readU16(rom, areaMap + 2 * (x + 64 * y)) >>> 6;
}

function readU32(rom: Uint8Array, offset: number): number {
  return (
    rom[offset]! |
    (rom[offset + 1]! << 8) |
    (rom[offset + 2]! << 16) |
    (rom[offset + 3]! << 24)
  ) >>> 0;
}

function readU16(rom: Uint8Array, offset: number): number {
  return rom[offset]! | (rom[offset + 1]! << 8);
}

function writeU16(rom: Uint8Array, offset: number, value: number): void {
  rom[offset] = value & 0xff;
  rom[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32(rom: Uint8Array, offset: number, value: number): void {
  rom[offset] = value & 0xff;
  rom[offset + 1] = (value >>> 8) & 0xff;
  rom[offset + 2] = (value >>> 16) & 0xff;
  rom[offset + 3] = (value >>> 24) & 0xff;
}
