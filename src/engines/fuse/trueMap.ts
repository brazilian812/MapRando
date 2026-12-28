import type {
  Bytes,
  FuseLogicModel,
  FuseSettings,
  TrueMapEdge,
  TrueMapPreview,
  TrueMapRoom,
} from '../types';

const GBA_BASE = 0x08000000;
const ROOT_ROOM = 0x0850EF9C;
const SECOND_ROOT_ROOM = 0x0852320C;
const AREA_MAP = 0x08116650;
const IGNORED_DESTINATION_ROOMS = new Set([0x0851FD70, 0x0851FB98, 0x085209B8, 0x08517790]);
const VANILLA_ONLY_ROOM_PAIRS = new Set([
  0x0850EF9C, 0x0850F15C, 0x0850F0B4, 0x0850F294, 0x08510504,
]);

interface Door {
  readonly room: number;
  readonly offset: number;
  readonly destination: number;
  readonly x: number;
  readonly y: number;
}

export interface TransitionPair {
  readonly orientation: 'horizontal' | 'vertical';
  readonly first: Door;
  readonly second: Door;
  readonly left: Door | null;
  readonly right: Door | null;
  readonly top: Door | null;
  readonly bottom: Door | null;
}

export interface TrueMapResult {
  readonly rom: Bytes;
  readonly pairCount: number;
  readonly shuffledPairCount: number;
  readonly writes: readonly TrueMapWrite[];
  readonly preview: TrueMapPreview;
}

export interface TrueMapWrite {
  readonly offset: number;
  readonly destination: number;
  readonly extras: Uint8Array;
}

export interface TrueMapBeatabilityReport {
  readonly verdict: 'clear' | 'blocked' | 'unknown';
  readonly reachedFinalArea: boolean;
  readonly collectedProgression: readonly string[];
  readonly unavailableProgression: readonly string[];
  readonly explanation: string;
}

const signedByte = (b: number): number => (b & 0x80) ? b - 0x100 : b;

function readU16(rom: Bytes, offset: number): number {
  return rom[offset]! | (rom[offset + 1]! << 8);
}

function readU32(rom: Bytes, offset: number): number {
  return (
    rom[offset]! |
    (rom[offset + 1]! << 8) |
    (rom[offset + 2]! << 16) |
    (rom[offset + 3]! << 24)
  ) >>> 0;
}

function writeU32(rom: Bytes, offset: number, value: number): void {
  rom[offset] = value & 0xff;
  rom[offset + 1] = (value >>> 8) & 0xff;
  rom[offset + 2] = (value >>> 16) & 0xff;
  rom[offset + 3] = (value >>> 24) & 0xff;
}

function gbaOffset(address: number): number {
  if (address < GBA_BASE || address >= GBA_BASE + 0x08000000) return -1;
  return address - GBA_BASE;
}

function roomWidth(rom: Bytes, room: number): number {
  const roomOffset = gbaOffset(room);
  if (roomOffset < 0) return 0;
  const layers = readU32(rom, roomOffset + 8);
  const layersOffset = gbaOffset(layers);
  if (layersOffset < 0) return 0;
  let maxWidth = 0;
  for (let i = 0; i < 3; i++) {
    const p = layersOffset + i * 12;
    if (p + 6 > rom.length) return 0;
    maxWidth = Math.max(maxWidth, readU16(rom, p + 4));
  }
  return maxWidth ? Math.round(maxWidth / 224) : 0;
}

function roomHeight(rom: Bytes, room: number): number {
  const roomOffset = gbaOffset(room);
  if (roomOffset < 0) return 0;
  const layers = readU32(rom, roomOffset + 8);
  const layersOffset = gbaOffset(layers);
  if (layersOffset < 0) return 0;
  let maxHeight = 0;
  for (let i = 0; i < 3; i++) {
    const p = layersOffset + i * 12;
    if (p + 8 > rom.length) return 0;
    maxHeight = Math.max(maxHeight, readU16(rom, p + 6));
  }
  return maxHeight ? Math.floor((maxHeight + 175) / 176) : 0;
}

function roomDoors(rom: Bytes, room: number): Door[] {
  const roomOffset = gbaOffset(room);
  if (roomOffset < 0 || roomOffset + 30 > rom.length) return [];
  const doors = readU32(rom, roomOffset + 24);
  const count = readU16(rom, roomOffset + 28);
  const doorsOffset = gbaOffset(doors);
  if (doorsOffset < 0 || count > 256 || doorsOffset + count * 16 > rom.length) return [];
  const out: Door[] = [];
  for (let i = 0; i < count; i++) {
    const offset = doorsOffset + i * 16;
    const destination = readU32(rom, offset);
    out.push({
      room,
      offset,
      destination,
      x: signedByte(rom[offset + 4]!),
      y: signedByte(rom[offset + 5]!),
    });
  }
  return out;
}

function reachableRooms(rom: Bytes, root = ROOT_ROOM): Set<number> {
  const seen = new Set<number>();
  const queue = [root];
  for (let head = 0; head < queue.length; head++) {
    if (head >= 1000) break;
    const room = queue[head]!;
    if (seen.has(room)) continue;
    seen.add(room);
    for (const door of roomDoors(rom, room)) {
      if (!IGNORED_DESTINATION_ROOMS.has(door.destination) && !seen.has(door.destination)) {
        queue.push(door.destination);
      }
    }
  }
  return seen;
}

export function findTrueMapTransitionPairs(rom: Bytes, includeVanillaOnly = false): TransitionPair[] {
  const pairs: TransitionPair[] = [];
  const pairedRightDoors = new Set<number>();
  const pairedBottomDoors = new Set<number>();
  const reachable = reachableRooms(rom);
  const rooms = [...reachable].sort((a, b) => a - b);
  for (const room of rooms) {
    const doors = roomDoors(rom, room);
    const width = roomWidth(rom, room);

    const left = doors.filter((d) => d.x === -1).sort((a, b) => a.y - b.y);
    for (const leftDoor of left) {
      if (leftDoor.destination === 0 || IGNORED_DESTINATION_ROOMS.has(leftDoor.destination)) continue;
      const destinationRoom = leftDoor.destination;
      const destinationDoors = roomDoors(rom, destinationRoom);
      const destinationWidth = roomWidth(rom, destinationRoom);
      const right = destinationDoors
        .filter((d) => d.destination === room && d.x === destinationWidth)
        .sort((a, b) => a.y - b.y);
      const rightDoor = right.find((door) => !pairedRightDoors.has(door.offset));
      if (!rightDoor) continue;
      if (!includeVanillaOnly && VANILLA_ONLY_ROOM_PAIRS.has(room) && VANILLA_ONLY_ROOM_PAIRS.has(destinationRoom)) continue;
      pairedRightDoors.add(rightDoor.offset);
      pairs.push({
        orientation: 'horizontal',
        first: leftDoor,
        second: rightDoor,
        left: leftDoor,
        right: rightDoor,
        top: null,
        bottom: null,
      });
    }

    const top = doors.filter((d) => d.x !== -1 && d.x !== width && d.y === -1).sort((a, b) => a.x - b.x);
    for (const topDoor of top) {
      if (topDoor.destination === 0 || IGNORED_DESTINATION_ROOMS.has(topDoor.destination)) continue;
      const destinationRoom = topDoor.destination;
      const destinationDoors = roomDoors(rom, destinationRoom);
      const destinationHeight = roomHeight(rom, destinationRoom);
      const bottom = destinationDoors
        .filter((d) => d.destination === room && d.x !== -1 && d.x !== roomWidth(rom, destinationRoom) &&
          (d.y === destinationHeight || d.y === 1))
        .sort((a, b) => a.x - b.x);
      const bottomDoor = bottom.find((door) => !pairedBottomDoors.has(door.offset));
      if (!bottomDoor) continue;
      if (!includeVanillaOnly && VANILLA_ONLY_ROOM_PAIRS.has(room) && VANILLA_ONLY_ROOM_PAIRS.has(destinationRoom)) continue;
      pairedBottomDoors.add(bottomDoor.offset);
      pairs.push({
        orientation: 'vertical',
        first: topDoor,
        second: bottomDoor,
        left: null,
        right: null,
        top: topDoor,
        bottom: bottomDoor,
      });
    }
  }
  return pairs;
}

class JavaRandom {
  private state: bigint;
  constructor(seed: number) {
    this.state = (BigInt.asUintN(64, BigInt(seed | 0)) ^ 0x5deece66dn) & ((1n << 48n) - 1n);
  }
  next(bits: number): number {
    this.state = (this.state * 0x5deece66dn + 0xbn) & ((1n << 48n) - 1n);
    return Number(BigInt.asIntN(32, this.state >> BigInt(48 - bits)));
  }
  nextInt(bound: number): number {
    if ((bound & -bound) === bound) return this.next(31) >> Math.clz32(bound);
    for (;;) {
      const bits = this.next(31);
      const value = bits % bound;
      if (((bits - value + (bound - 1)) | 0) >= 0) return value;
    }
  }
}

interface DoorFields {
  readonly destination: number;
  readonly extras: Uint8Array;
}

function snapshot(rom: Bytes, door: Door): DoorFields {
  return {
    destination: door.destination,
    extras: rom.slice(door.offset + 6, door.offset + 14),
  };
}

function applyFields(rom: Bytes, door: Door, fields: DoorFields, destination: number): void {
  writeU32(rom, door.offset, destination);
  rom.set(fields.extras, door.offset + 6);
  // +4/+5 are the door's own screen position and deliberately stay untouched.
}

function connectedWithPermutation(
  baseAdjacency: ReadonlyMap<number, ReadonlySet<number>>,
  pairs: readonly TransitionPair[],
  mutableIndices: readonly number[],
  destinations: readonly number[],
): boolean {
  const adjacency = new Map<number, Set<number>>();
  for (const [room, neighbors] of baseAdjacency) adjacency.set(room, new Set(neighbors));
  for (let i = 0; i < mutableIndices.length; i++) {
    const source = pairs[mutableIndices[i]!]!.first.room;
    const destination = pairs[destinations[i]!]!.second.room;
    adjacency.get(source)?.add(destination);
    adjacency.get(destination)?.add(source);
  }

  const roots = [ROOT_ROOM, SECOND_ROOT_ROOM];
  const seen = new Set<number>();
  const queue = roots.filter((root) => adjacency.has(root));
  for (let head = 0; head < queue.length; head++) {
    const room = queue[head]!;
    if (seen.has(room)) continue;
    seen.add(room);
    for (const neighbor of adjacency.get(room) ?? []) {
      if (!seen.has(neighbor)) queue.push(neighbor);
    }
  }
  return [...adjacency.keys()].every((room) => seen.has(room));
}

function roomMapPosition(rom: Bytes, room: number): TrueMapRoom | null {
  const roomOffset = gbaOffset(room);
  if (roomOffset < 0 || roomOffset + 36 > rom.length) return null;
  const raw = readU16(rom, roomOffset + 34);
  return { address: room, x: raw & 0x7f, y: (raw >>> 7) & 0x7f };
}

export function buildTrueMapPreview(rom: Bytes): TrueMapPreview {
  const reachable = reachableRooms(rom);
  const all = new Set(reachable);
  const secondRootReachable = reachableRooms(rom, SECOND_ROOT_ROOM);
  for (const address of secondRootReachable) all.add(address);

  const rooms: TrueMapRoom[] = [];
  for (const address of [...all].sort((a, b) => a - b)) {
    const room = roomMapPosition(rom, address);
    if (room) rooms.push(room);
  }

  const knownRooms = new Set(all);
  const edges: TrueMapEdge[] = [];
  for (const room of all) {
    for (const door of roomDoors(rom, room)) {
      if (!knownRooms.has(door.destination)) continue;
      const width = roomWidth(rom, room);
      const orientation: TrueMapEdge['orientation'] =
        door.x === -1 || door.x === width ? 'horizontal' : 'vertical';
      edges.push({ from: room, to: door.destination, orientation });
    }
  }
  return {
    rooms,
    edges,
    reachable: [...new Set([...reachable, ...secondRootReachable])].sort((a, b) => a - b),
  };
}

export function trueMapRandomize(
  rom: Bytes,
  seed: number,
  includeVanillaOnly = false,
  scope: 'all' | 'area' = 'all',
): TrueMapResult {
  const out = rom.slice();
  const pairs = findTrueMapTransitionPairs(out, includeVanillaOnly);
  if (pairs.length < 2) {
    return { rom: out, pairCount: pairs.length, shuffledPairCount: 0, writes: [], preview: buildTrueMapPreview(out) };
  }

  const rng = new JavaRandom(seed);
  const writes = new Map<number, TrueMapWrite>();
  let shuffledPairCount = 0;
  const originalReachable = new Set([
    ...reachableRooms(out, ROOT_ROOM),
    ...reachableRooms(out, SECOND_ROOT_ROOM),
  ]);
  const areaForRoom = new Map<number, number>();
  if (scope === 'area') {
    const areaMapOffset = gbaOffset(AREA_MAP);
    for (const room of originalReachable) {
      const position = roomMapPosition(out, room);
      if (!position || position.x >= 64 || position.y >= 64 || areaMapOffset < 0) continue;
      const areaOffset = areaMapOffset + 2 * (position.x + 64 * position.y);
      if (areaOffset + 2 <= out.length) areaForRoom.set(room, readU16(out, areaOffset) >>> 6);
    }
  }

  for (const orientation of ['horizontal', 'vertical'] as const) {
    const sameOrientation = pairs
      .filter((pair) => pair.orientation === orientation);
    const mutableIndices = sameOrientation
      .map((pair, index) => ({ pair, index }))
      .filter(({ pair }) => (
        orientation === 'horizontal'
        && !VANILLA_ONLY_ROOM_PAIRS.has(pair.first.room)
        && !VANILLA_ONLY_ROOM_PAIRS.has(pair.second.room)
        && (scope === 'all' || (
          areaForRoom.has(pair.first.room) &&
          areaForRoom.get(pair.first.room) === areaForRoom.get(pair.second.room)
        ))
      ))
      .map(({ index }) => index);
    const groups = scope === 'all'
      ? [mutableIndices]
      : [...new Set(mutableIndices.map((index) => areaForRoom.get(sameOrientation[index]!.first.room)!))]
          .map((areaId) => mutableIndices.filter(
            (index) => areaForRoom.get(sameOrientation[index]!.first.room) === areaId,
          ));

    for (const group of groups) {
      if (group.length < 2) continue;
      const pairedOffsets = new Set<number>();
      for (const index of group) {
        const pair = sameOrientation[index]!;
        pairedOffsets.add(pair.first.offset);
        pairedOffsets.add(pair.second.offset);
      }
      const baseAdjacency = new Map<number, Set<number>>();
      for (const room of originalReachable) {
        const neighbors = new Set<number>();
        for (const door of roomDoors(out, room)) {
          if (!pairedOffsets.has(door.offset) && originalReachable.has(door.destination)) {
            neighbors.add(door.destination);
          }
        }
        baseAdjacency.set(room, neighbors);
      }

      const snapshots = sameOrientation.map((pair) => ({
        first: snapshot(out, pair.first),
        second: snapshot(out, pair.second),
      }));

      let destinations = group.slice();
      let bestDestinations = destinations.slice();
      let bestChangedCount = 0;
      for (let attempt = 0; attempt < 4096; attempt++) {
        const positions: number[] = [];
        const moveSize = Math.min(3, destinations.length);
        while (positions.length < moveSize) {
          const position = rng.nextInt(destinations.length);
          if (!positions.includes(position)) positions.push(position);
        }

        const candidate = destinations.slice();
        if (moveSize === 2 || rng.nextInt(2) === 0) {
          [candidate[positions[0]!], candidate[positions[1]!]] =
            [candidate[positions[1]!]!, candidate[positions[0]!]!];
        } else {
          const first = candidate[positions[0]!]!;
          candidate[positions[0]!] = candidate[positions[1]!]!;
          candidate[positions[1]!] = candidate[positions[2]!]!;
          candidate[positions[2]!] = first;
        }

        if (!connectedWithPermutation(baseAdjacency, sameOrientation, group, candidate)) continue;
        destinations = candidate;
        const changedCount = destinations.reduce((count, destinationIndex, i) => {
          const sourcePair = sameOrientation[group[i]!]!;
          const destinationPair = sameOrientation[destinationIndex]!;
          return count + (destinationPair.second.room !== sourcePair.first.destination ? 1 : 0);
        }, 0);
        if (changedCount > bestChangedCount) {
          bestChangedCount = changedCount;
          bestDestinations = destinations.slice();
        }
      }
      if (bestChangedCount === 0) continue;

      const candidate = out.slice();
      for (let i = 0; i < group.length; i++) {
        const sourceIndex = group[i]!;
        const sourcePair = sameOrientation[sourceIndex]!;
        const destinationIndex = bestDestinations[i]!;
        const destinationPair = sameOrientation[destinationIndex]!;
        const source = snapshots[sourceIndex]!;
        const destination = snapshots[destinationIndex]!;

        applyFields(candidate, sourcePair.first, destination.first, destinationPair.second.room);
        applyFields(candidate, destinationPair.second, source.second, sourcePair.first.room);
      }

      out.set(candidate);
      shuffledPairCount += bestChangedCount;
      for (let i = 0; i < group.length; i++) {
        const sourceIndex = group[i]!;
        const sourcePair = sameOrientation[sourceIndex]!;
        const destinationIndex = bestDestinations[i]!;
        if (destinationIndex === sourceIndex) continue;
        const destinationPair = sameOrientation[destinationIndex]!;
        const source = snapshots[sourceIndex]!;
        const destination = snapshots[destinationIndex]!;
        writes.set(sourcePair.first.offset, {
          offset: sourcePair.first.offset,
          destination: destinationPair.second.room,
          extras: destination.first.extras.slice(),
        });
        writes.set(destinationPair.second.offset, {
          offset: destinationPair.second.offset,
          destination: sourcePair.first.room,
          extras: source.second.extras.slice(),
        });
      }
    }
  }
  return {
    rom: out,
    pairCount: pairs.length,
    shuffledPairCount,
    writes: [...writes.values()],
    preview: buildTrueMapPreview(out),
  };
}

export function checkTrueMapBeatability(
  originalRom: Bytes,
  randomizedRom: Bytes,
  model: FuseLogicModel,
  settings: FuseSettings,
): TrueMapBeatabilityReport {
  if (settings.options.obfPickups === 'true') {
    return unknownBeatability('Pickup obfuscation prevents safe reading of the progression placements.');
  }

  const rooms = new Set([
    ...reachableRooms(originalRom, ROOT_ROOM),
    ...reachableRooms(originalRom, SECOND_ROOT_ROOM),
  ]);
  const roomAreas = new Map<number, { areaId: number; x: number; y: number }>();
  const entityRooms = new Map<number, number>();
  const areaMapOffset = gbaOffset(AREA_MAP);
  if (areaMapOffset < 0 || areaMapOffset + 64 * 64 * 2 > originalRom.length) {
    return unknownBeatability('The base ROM has no readable room-to-area map table.');
  }

  for (const room of rooms) {
    const position = roomMapPosition(originalRom, room);
    if (!position || position.x >= 64 || position.y >= 64) continue;
    const cell = readU16(originalRom, areaMapOffset + 2 * (position.x + 64 * position.y));
    roomAreas.set(room, { areaId: cell >>> 6, x: position.x, y: position.y });
    const roomOffset = gbaOffset(room);
    const entities = gbaOffset(readU32(originalRom, roomOffset + 20));
    if (entities < 0) continue;
    for (let i = 0; i < 2048; i++) {
      const entityOffset = entities + i * 12;
      if (entityOffset + 12 > originalRom.length) break;
      const x = readU16(originalRom, entityOffset);
      const y = readU16(originalRom, entityOffset + 2);
      if (x === 0x7fff && y === 0x7fff) break;
      entityRooms.set(GBA_BASE + entityOffset, room);
    }
  }

  const nodesById = new Map(model.nodes.map((node) => [node.id, node]));
  const anchors = model.locations.flatMap((location) => {
    const room = entityRooms.get(location.entityAddress);
    const position = room === undefined ? undefined : roomAreas.get(room);
    const node = nodesById.get(location.graphNode);
    return position && node ? [{ room: room!, ...position, node: node.id, area: node.area }] : [];
  });
  if (anchors.length === 0) {
    return unknownBeatability('No Fuse item locations could be mapped to rooms.');
  }

  const areaNames = new Map(model.areas.map((area) => [area.id, area.name]));
  const roomNode = new Map<number, number>();
  for (const room of rooms) {
    const position = roomAreas.get(room);
    if (!position) continue;
    const candidates = anchors.filter((anchor) => anchor.areaId === position.areaId);
    if (candidates.length) {
      candidates.sort((a, b) =>
        Math.abs(a.x - position.x) + Math.abs(a.y - position.y) -
        (Math.abs(b.x - position.x) + Math.abs(b.y - position.y)),
      );
      roomNode.set(room, candidates[0]!.node);
      continue;
    }
    const areaName = areaNames.get(position.areaId);
    const fallback = model.nodes.find((node) => node.area === areaName);
    if (fallback) roomNode.set(room, fallback.id);
  }

  const logicEdges = model.edges.filter((edge) => {
    const from = nodesById.get(edge.from);
    const to = nodesById.get(edge.to);
    return from?.area === to?.area;
  });
  const doorEdges: FuseLogicModel['edges'] = [];
  for (const room of rooms) {
    const from = roomNode.get(room);
    if (from === undefined) continue;
    for (const door of roomDoors(randomizedRom, room)) {
      const to = roomNode.get(door.destination);
      if (to === undefined || from === to) continue;
      doorEdges.push({ from, to, skills: [], triggers: [], flags: [] });
    }
  }
  const edgesBySource = new Map<number, FuseLogicModel['edges']>();
  for (const edge of [...logicEdges, ...doorEdges]) {
    const list = edgesBySource.get(edge.from) ?? [];
    list.push(edge);
    edgesBySource.set(edge.from, list);
  }

  const triggersByNode = new Map<number, string[]>();
  for (const trigger of model.triggers) {
    const list = triggersByNode.get(trigger.node) ?? [];
    list.push(trigger.name);
    triggersByNode.set(trigger.node, list);
  }

  const codeNames = new Map<number, string>([
    [0x0601, 'Float'], [0x0602, 'GiantBat'], [0x0603, 'Panther'],
    [0x0612, 'Rush'], [0x0613, 'Rush'], [0x0614, 'Rush'],
    [0x0701, 'Undine'], [0x0702, 'Skula'],
    [0x0801, 'Backdash'], [0x0802, 'Slide'], [0x0803, 'DoubleJump'],
    [0x0804, 'Kicker'], [0x0805, 'HighJump'], [0x0806, 'TimeStop'],
    [0x021a, 'Book1'], [0x021b, 'Book2'], [0x021c, 'Book3'],
  ]);
  const inventory = new Set<number>();
  if (settings.options.backdash === 'true') inventory.add(0x0801);
  const collected = new Set<string>();
  const collectedLocations = new Set<number>();
  const flags = logicFlags(settings);
  let finalReached = false;
  let graphReachable = new Set<number>();
  let virtualDracSouls = false;

  for (let pass = 0; pass < 24; pass++) {
    const skills = logicSkills(inventory, settings, virtualDracSouls);
    const triggers = new Set<string>();
    graphReachable = new Set<number>();
    const root = model.nodes.find((node) => node.area === 'InnerCorridor' && node.name === 'Start');
    if (root) {
      graphReachable.add(root.id);
      let previousSize = -1;
      while (previousSize !== graphReachable.size) {
        previousSize = graphReachable.size;
        const queue = [...graphReachable];
        for (let head = 0; head < queue.length; head++) {
          const node = queue[head]!;
          for (const trigger of triggersByNode.get(node) ?? []) triggers.add(trigger);
          for (const edge of edgesBySource.get(node) ?? []) {
            if (edge.skills.every((skill) => skills.has(skill)) &&
                edge.triggers.every((trigger) => triggers.has(trigger)) &&
                edge.flags.every((flag) => flags.has(flag)) &&
                !graphReachable.has(edge.to)) {
              graphReachable.add(edge.to);
              queue.push(edge.to);
            }
          }
        }
      }
    }
    if (root === undefined) return unknownBeatability('Fuse logic graph has no InnerCorridor:Start node.');

    const finalNode = model.nodes.find((node) => node.area === 'Chaotic' && node.name === 'End');
    finalReached = finalNode !== undefined && graphReachable.has(finalNode.id);
    const gained: number[] = [];
    for (const location of model.locations) {
      if (!graphReachable.has(location.graphNode)) continue;
      const entityOffset = gbaOffset(location.entityAddress);
      if (entityOffset < 0 || entityOffset + 12 > randomizedRom.length) continue;
      const code = (randomizedRom[entityOffset + 6]! << 8) | randomizedRom[entityOffset + 10]!;
      const itemName = codeNames.get(code);
      if (!itemName) continue;
      collectedLocations.add(location.id);
      if (!inventory.has(code)) {
        inventory.add(code);
        collected.add(`${itemName} at ${location.area} - ${location.label}`);
        gained.push(code);
      }
    }

    const grahmTrigger = model.triggers.find((trigger) => trigger.name === 'grahm_precond');
    if (!virtualDracSouls && grahmTrigger && graphReachable.has(grahmTrigger.node)) {
      virtualDracSouls = true;
      gained.push(0x0d00);
    }
    if (gained.length === 0) break;
  }

  const unavailable = model.locations.flatMap((location) => {
    const entityOffset = gbaOffset(location.entityAddress);
    if (entityOffset < 0 || entityOffset + 12 > randomizedRom.length) return [];
    const code = (randomizedRom[entityOffset + 6]! << 8) | randomizedRom[entityOffset + 10]!;
    const item = codeNames.get(code);
    if (!item || collectedLocations.has(location.id)) return [];
    return [`${item} at ${location.area} - ${location.label}`];
  });
  const unmappedCount = model.locations.length - anchors.length;
  const mappingNote = unmappedCount
    ? ` ${unmappedCount} Fuse item location(s) were not room anchors; their Fuse logic nodes were still simulated.`
    : '';

  return {
    verdict: finalReached ? 'clear' : 'blocked',
    reachedFinalArea: finalReached,
    collectedProgression: [...collected],
    unavailableProgression: unavailable,
    explanation: finalReached
      ? `The projected room/logic graph reaches the final area with the simulated progression items.${mappingNote}`
      : `The projected room/logic graph cannot reach the final area with the progression items it can collect.${mappingNote}`,
  };
}

function unknownBeatability(explanation: string): TrueMapBeatabilityReport {
  return {
    verdict: 'unknown',
    reachedFinalArea: false,
    collectedProgression: [],
    unavailableProgression: [],
    explanation,
  };
}

function logicFlags(settings: FuseSettings): Set<string> {
  const flags = new Set(['map_v', 'loc_clc']);
  const logic = settings.options.logic ?? 'AreaTechTiers2';
  if (!logic.endsWith('Easy')) flags.add('l_norm');
  if (logic.endsWith('Hard') || logic.endsWith('Expert')) flags.add('l_hard');
  if (logic.endsWith('Expert')) flags.add('l_exp');
  if (flags.has('l_norm')) flags.add('br_allow');
  if (flags.has('l_exp')) flags.add('seq_br');
  if (settings.options.enemy === 'Vanilla') flags.add('en_v');
  const grahm = settings.options.grahm ?? 'BookSouls';
  if (grahm === 'BookSouls') {
    flags.add('g_bs');
    flags.add('g_no_ab');
  } else if (grahm === 'AllBosses') {
    flags.add('g_no_bs');
    flags.add('g_ab');
  } else if (grahm === 'NoCheck') {
    flags.add('g_no_bs');
    flags.add('g_no_ab');
  } else if (grahm === 'SoulBossObjectives') {
    flags.add('g_bs');
    flags.add('g_someb');
  }
  return flags;
}

function logicSkills(inventory: ReadonlySet<number>, settings: FuseSettings, dracSouls: boolean): Set<string> {
  const has = (code: number) => inventory.has(code);
  const backdash = has(0x0801) || settings.options.backdash === 'true';
  const normal = (settings.options.logic ?? 'AreaTechTiers2') !== 'AreaTechTiers2Easy';
  const hard = /Hard|Expert/.test(settings.options.logic ?? '');
  const expert = /Expert/.test(settings.options.logic ?? '');
  const float = has(0x0601);
  const doubleJump = has(0x0803);
  const panther = has(0x0603);
  const highJump = has(0x0805);
  const giantBat = has(0x0602);
  const kicker = has(0x0804);
  const undine = has(0x0701);
  const skula = has(0x0702);
  const rush = has(0x0612) || has(0x0613) || has(0x0614);
  const books = has(0x021a) && has(0x021b) && has(0x021c);
  const skills = new Set<string>();
  const grant = (name: string, value: boolean) => { if (value) skills.add(name); };
  grant('fl_s', float || doubleJump || panther || highJump || giantBat || (backdash && hard));
  grant('fl', float || doubleJump || panther || highJump || giantBat);
  grant('dj', doubleJump || highJump || giantBat);
  grant('bump', doubleJump || highJump || giantBat || (panther && hard));
  grant('fl_ml', (doubleJump && (float || panther || (backdash && hard))) || highJump || giantBat);
  grant('fl_l', (doubleJump && (float || panther)) || highJump || giantBat);
  grant('p_clmb', (panther && normal) || highJump || giantBat);
  grant('kick', (doubleJump && kicker && hard) || highJump || giantBat);
  grant('bckdsh', backdash && normal);
  grant('bd_door', backdash || hard);
  grant('wtr_low', (doubleJump && hard) || (doubleJump && undine) || highJump || giantBat);
  grant('wtr_high', (doubleJump && kicker && hard) || (doubleJump && panther && expert) || (doubleJump && undine) || highJump || giantBat);
  grant('wtr_rush', rush && undine);
  grant('swim', skula && (doubleJump || (highJump && normal) || hard));
  grant('fly', highJump || giantBat);
  grant('fly_high', highJump || (giantBat && settings.options.levelexp !== 'Lvl1'));
  grant('slide', has(0x0802) || (giantBat && normal));
  grant('bat', giantBat);
  grant('time', has(0x0806));
  grant('br_fl', normal && (panther || doubleJump || highJump || giantBat));
  grant('br_ceil', normal && (panther || doubleJump || highJump || giantBat));
  grant('b_info', books && (!expert || (giantBat && skula)));
  const grahm = settings.options.grahm ?? 'BookSouls';
  grant('grahm_sreq', ['BookSouls', 'SoulBossObjectives'].includes(grahm) && books && dracSouls &&
    (!expert || (giantBat && skula)));
  grant('boss', doubleJump || highJump || giantBat);
  grant('init', inventory.size > 0);
  return skills;
}

export function applyTrueMapWrites(rom: Bytes, writes: readonly TrueMapWrite[]): Bytes {
  const out = rom.slice();
  for (const write of writes) {
    if (write.offset < 0 || write.offset + 14 > out.length) continue;
    writeU32(out, write.offset, write.destination);
    out.set(write.extras, write.offset + 6);
  }
  return out;
}
