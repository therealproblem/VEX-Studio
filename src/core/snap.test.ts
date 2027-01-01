import { expect, test } from 'vitest'
import type { Connector } from './connectors.ts'
import type { Part } from './part.ts'
import type { PlacedPart, Pose } from './project.ts'
import { canJoin, findJoints, follow, inLine, inWorld, join, joinedTo, pullOff, rowEnds, swing, turnToMeet, type Joint } from './snap.ts'
import { compose, dot, NO_TURN, turn, type Vec3 } from './vec.ts'

const hole = (at: Vec3, extra: Partial<Connector> = {}): Connector => ({ kind: 'hole', at, dir: [0, 0, 1], side: [1, 0, 0], through: true, ...extra })
const pin = (z: number): Connector => ({ kind: 'pin', at: [0, 0, z], dir: [0, 0, Math.sign(z)], side: [1, 0, 0], tip: true })
const shaft = (z: number, tip = false): Connector => ({ kind: 'shaft', at: [0, 0, z], dir: [0, 0, z < 0 ? -1 : 1], side: [1, 0, 0], tip })
const part = (id: string, connectors: Connector[]): [string, Part] => [id, { id, connectors } as Part]

const library = new Map([
  part('beam', [hole([0, 0, 0]), hole([12.7, 0, 0])]),
  part('pin', [pin(-3.175), pin(3.175)]),
  part('motor', [hole([0, 0, -3.05], { through: false }), { ...hole([12.7, 0, -3.05], { through: false }), kind: 'socket' }]),
  part('shaft', [shaft(-6.35, true), shaft(0), shaft(6.35, true)]),
])
const own = (id: string, index: number) => library.get(id)!.connectors[index]
const place = (id: number, name: string, pose: Pose): PlacedPart => ({ id, part: name, ...pose })
const HOME: Pose = { position: [0, 0, 0], rotation: NO_TURN }
const plain = { view: [0, 0, -1] as Vec3, flip: false, spin: 0 }

const expectJoined = (moved: Connector, target: Connector) => {
  moved.at.forEach((v, i) => expect(v).toBeCloseTo(target.at[i]))
  expect(Math.abs(dot(moved.dir, target.dir))).toBeCloseTo(1)
}

test('a pin turns itself to fit a hole, and goes in from the camera side', () => {
  const tilted: Pose = { position: [50, 20, 3], rotation: turn([0, 1, 0], Math.PI / 2) }
  for (const view of [[0, 0, -1], [0, 0, 1]] as Vec3[]) {
    const pose = join(own('pin', 1), tilted, own('beam', 1), { ...plain, view })
    const moved = inWorld(own('pin', 1), pose)
    expectJoined(moved, own('beam', 1))
    expect(dot(moved.dir, view)).toBeCloseTo(1)
  }
})

test('without a camera, a part that already fits is not turned', () => {
  const crooked: Pose = { position: [50, 20, 3], rotation: turn([0, 0, 1], 0.4) }
  for (const end of [own('pin', 0), own('pin', 1)]) {
    const pose = join(end, crooked, own('beam', 1), { flip: false, spin: 0 })
    expectJoined(inWorld(end, pose), own('beam', 1))
    pose.rotation.forEach((v, i) => expect(v).toBeCloseTo(crooked.rotation[i]))
  }
})

test('parts join whichever way each has been turned', () => {
  const quarters = [0, 1, 2, 3].map((i) => (i * Math.PI) / 2)
  const turns = quarters.flatMap((a) => quarters.flatMap((b) => quarters.map((c) => compose(turn([0, 0, 1], a), compose(turn([0, 1, 0], b), turn([1, 0, 0], c))))))
  for (const rotation of turns)
    for (const flip of [false, true]) {
      const target = inWorld(own('beam', 1), { position: [50, 20, 3], rotation })
      expectJoined(inWorld(own('pin', 1), join(own('pin', 1), HOME, target, { ...plain, flip })), target)
      expectJoined(inWorld(own('beam', 0), join(own('beam', 0), { position: [0, 0, 0], rotation }, own('pin', 1), { ...plain, flip })), own('pin', 1))
    }
})

test('beams stacked with a pin are 6.35 mm apart', () => {
  const pinPose = join(own('pin', 0), HOME, own('beam', 0), plain)
  const free = inWorld(own('pin', 1), pinPose)
  const beamPose = join(own('beam', 1), HOME, free, plain)
  expect(Math.abs(beamPose.position[2])).toBeCloseTo(6.35)
  expect(beamPose.position[0]).toBeCloseTo(-12.7)
})

test('closed holes only take the tip, from the open side', () => {
  const socket = own('motor', 1)
  expect(canJoin(own('shaft', 0), socket)).toBe(true)
  expect(canJoin(own('shaft', 1), socket)).toBe(false)
  for (const flip of [false, true]) {
    const pose = join(own('shaft', 0), HOME, socket, { ...plain, view: [0, 0, 1], flip })
    expectJoined(inWorld(own('shaft', 0), pose), socket)
    expect(inWorld(own('shaft', 2), pose).at[2]).toBeGreaterThan(socket.at[2]) // the rest sticks out
  }
})

test('flip and spin turn a part around its joint', () => {
  const target = own('beam', 0)
  const usual = join(own('pin', 0), HOME, target, plain)
  const flipped = join(own('pin', 0), HOME, target, { ...plain, flip: true })
  expect(inWorld(own('pin', 1), usual).at[2]).toBeCloseTo(-inWorld(own('pin', 1), flipped).at[2])

  const free = inWorld(own('pin', 1), usual)
  const beam = join(own('beam', 0), HOME, free, { ...plain, spin: Math.PI / 2 })
  expect(Math.abs(inWorld(own('beam', 1), beam).at[1])).toBeCloseTo(12.7)
})

test('a slightly turned shaft squares up with its socket', () => {
  const crooked: Pose = { ...HOME, rotation: turn([0, 0, 1], 0.3) }
  const side = inWorld(own('shaft', 0), join(own('shaft', 0), crooked, own('motor', 1), plain)).side
  expect(Math.max(...side.map(Math.abs))).toBeCloseTo(1)
})

test('only matching kinds and sizes join', () => {
  expect(canJoin(own('beam', 0), own('beam', 1))).toBe(false)
  expect(canJoin(own('pin', 0), own('shaft', 0))).toBe(false)
  expect(canJoin(own('pin', 0), own('motor', 1))).toBe(false)
  const wheel = (kind: 'rim' | 'tire', size: number): Connector => ({ ...hole([0, 0, 0]), kind, size })
  expect(canJoin(wheel('rim', 44), wheel('tire', 44))).toBe(true)
  expect(canJoin(wheel('rim', 44), wheel('tire', 64))).toBe(false)
})

test('a part makes a row if one end fits straight into the other', () => {
  const row = (...connectors: Connector[]) => !!rowEnds({ connectors } as Part)
  const socket = (dir: Vec3, through = false) => hole([0, 0, -3.175], { dir, through })
  expect(row(pin(3.175), socket([0, 0, -1]))).toBe(true)
  expect(row(pin(3.175), socket([0, 0, 1], true))).toBe(true)
  expect(row(pin(3.175), socket([0, 0, 1]))).toBe(false) // a closed hole that opens the wrong way
  expect(row(pin(3.175), socket([0, 1, 0], true))).toBe(false) // round a corner
  for (const { connectors } of library.values()) expect(row(...connectors)).toBe(false)
})

test('finds joints wherever the model is, and none once parts separate', () => {
  const base: Pose = { position: [101.3, -7.7, 55.9], rotation: compose(turn([0, 1, 0], 1), turn([1, 0, 0], 0.4)) }
  const beam = place(1, 'beam', base)
  const target = inWorld(own('beam', 1), beam)
  const pinPart = place(2, 'pin', join(own('pin', 0), HOME, target, plain))
  const second = place(3, 'beam', join(own('beam', 0), HOME, inWorld(own('pin', 1), pinPart), plain))
  expect(findJoints([beam, pinPart, second], library)).toEqual([
    { male: [2, 0], female: [1, 1] },
    { male: [2, 1], female: [3, 0] },
  ])
  second.position = [second.position[0] + 1, second.position[1], second.position[2]]
  expect(findJoints([beam, pinPart, second], library)).toHaveLength(1)
})

test('a group keeps its joints when its lead part moves', () => {
  const beam = place(1, 'beam', HOME)
  const pinPart = place(2, 'pin', join(own('pin', 0), HOME, own('beam', 0), plain))
  const to: Pose = { position: [40, 5, -9], rotation: turn([0, 1, 0], 2) }
  const moved = [beam, pinPart].map((p) => follow(p, beam, to))
  expect(moved[0].position).toEqual(to.position)
  expect(findJoints(moved, library)).toHaveLength(1)
})

test('parts are in line if they can join without turning', () => {
  const up = (c: Connector, dir: Vec3): Connector => ({ ...c, dir })
  const [tip, open, closed] = [own('shaft', 2), own('beam', 0), own('motor', 1)]
  expect([inLine(tip, open), inLine(open, up(tip, [0, 0, -1]))]).toEqual([true, true]) // either way through
  expect(inLine(up(tip, [0, 1, 0]), open)).toBe(false)
  expect([inLine(tip, closed), inLine(closed, up(tip, [0, 0, -1]))]).toEqual([false, true]) // only in from the open side
})

test('a piece turns as one to meet a part, no further than it has to', () => {
  const beam = place(1, 'beam', { position: [30, 6, -20], rotation: NO_TURN })
  const pinPart = place(2, 'pin', join(own('pin', 0), HOME, inWorld(own('beam', 0), beam), plain))
  const free = inWorld(own('pin', 1), pinPart)
  for (const up of [1, -1])
    for (const flip of [false, true]) {
      const held = place(3, 'beam', join(own('beam', 0), HOME, { ...free, dir: [0, up, 0] }, plain))
      expect(findJoints([beam, pinPart, held], library)).toHaveLength(1)
      const turned = turnToMeet([beam, pinPart], free, inWorld(own('beam', 0), held), { flip, spin: 0 })
      expect(findJoints([...turned, held], library)).toHaveLength(2)
      expect(2 * Math.acos(Math.abs(turned[0].rotation[3]))).toBeCloseTo(Math.PI / 2)
      // Up and down are as far, so it stays above the floor unless it is flipped.
      expect(turned[0].position[1] - held.position[1]).toBeCloseTo(flip ? -6.35 : 6.35)
    }
})

test('a piece is everything joined, directly or through other parts', () => {
  const joint = (male: number, female: number): Joint => ({ male: [male, 0], female: [female, 0] })
  const joints = [joint(3, 4), joint(2, 3), joint(1, 2), joint(8, 9)] // the chain is listed backwards on purpose
  expect([...joinedTo([1], joints)].sort()).toEqual([1, 2, 3, 4])
  expect([...joinedTo([4, 9], joints)].sort()).toEqual([1, 2, 3, 4, 8, 9])
  expect([...joinedTo([5], joints)]).toEqual([5])
})

test('pulling a middle part splits the piece on the side pulled away from', () => {
  const wide = new Map([
    ['beam', { ...library.get('beam')!, box: [[-3, -3, -3], [15.7, 3, 3]] } as Part],
    ['pin', { ...library.get('pin')!, box: [[-3, -3, -6], [3, 3, 6]] } as Part],
  ])
  // Three beams stepping right and up, joined by pins 2 and 4. Pin 6 is in the middle beam and holds nothing else.
  const at = (id: number, name: string, x: number, z: number) => place(id, name, { position: [x, 0, z], rotation: NO_TURN })
  const chain = [at(1, 'beam', 0, 0), at(2, 'pin', 12.7, 3.175), at(3, 'beam', 12.7, 6.35), at(4, 'pin', 25.4, 9.525), at(5, 'beam', 25.4, 12.7)]
  const towards = (dir: Vec3, hand: Vec3) => (spot: Vec3) => {
    const from = hand.map((v, i) => v - spot[i]) as Vec3
    return dot(from, dir) / Math.hypot(...from)
  }
  const pull = (id: number, dir: Vec3, parts = chain) => [...pullOff(id, parts, wide, towards(dir, [19.05, 0, 6.35]))].sort()
  expect(findJoints(chain, wide)).toHaveLength(4)
  expect(pull(3, [1, 0, 0])).toEqual([3, 4, 5])
  expect(pull(3, [-1, 0, 0])).toEqual([1, 2, 3])
  expect(pull(3, [0, 0, 1])).toEqual([3, 4, 5]) // straight up works too: the first beam is underneath
  expect(pull(3, [0, 0, -1])).toEqual([1, 2, 3])
  expect(pull(5, [-1, 0, 0])).toEqual([5]) // an end part comes off alone, whichever way it is pulled

  const ends = [chain[2], chain[3], chain[4], at(6, 'pin', 12.7, 3.175)]
  for (const x of [1, -1]) expect(pull(3, [x, 0, 0], ends)).toEqual([3, 6])
  expect(pull(3, [1, 0, 0], [chain[2], ends[3]])).toEqual([3])
})

test('a part held by one joint swings to where its other holes meet pins too', () => {
  const P = 12.7
  const stud = (x: number, y: number): Connector => ({ ...pin(1), at: [x, y, 0] })
  const beam = [0, 1, 2].map((i) => hole([i * P, 0, 0]))
  const aside = stud(P * Math.cos(0.5), P * Math.sin(0.5))
  expect(swing(beam[0], beam, [stud(0, 0)])).toBe(0) // nothing else in reach
  expect(swing(beam[0], beam, [stud(0, 0), stud(0, P)])).toBeCloseTo(Math.PI / 2)
  expect(swing(beam[0], beam, [stud(0, 0), stud(P, 0), stud(0, P)])).toBe(0) // joins as many where it is
  expect(swing(beam[0], beam, [stud(0, 0), stud(0, P), aside])).toBeCloseTo(0.5) // the least turning
  expect(swing(beam[0], beam, [stud(0, 0), stud(0, P), stud(0, 2 * P), aside])).toBeCloseTo(Math.PI / 2) // but the most joints first

  // Across a 3-4-5 triangle, whichever way up the beam is, and added to the spin that `join` takes.
  const brace = [hole([0, 0, 0]), hole([5 * P, 0, 0])]
  const studs = [stud(0, 0), stud(3 * P, 4 * P)]
  for (const flip of [false, true]) {
    const pose = join(brace[0], HOME, studs[0], { ...plain, flip })
    const by = swing(inWorld(brace[0], pose), brace.map((c) => inWorld(c, pose)), studs)
    expect(Math.abs(by)).toBeCloseTo(Math.atan2(4, 3))
    expectJoined(inWorld(brace[1], join(brace[0], HOME, studs[0], { ...plain, flip, spin: by })), studs[1])
  }
})
