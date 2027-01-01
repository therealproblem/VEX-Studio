import { describe, expect, test } from 'vitest'
import type { Connector } from './connectors.ts'
import { startMotion, type Motion } from './motion.ts'
import type { Part } from './part.ts'
import type { Cable, PlacedPart } from './project.ts'
import { add, compose, distance, dot, flatten, inverse, NO_TURN, rotate, times, turn, turnBetween, unit, type Quat, type Vec3 } from './vec.ts'

const [X, Y, Z]: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
const RAD = Math.PI / 180
const end = (kind: Connector['kind'], at: Vec3, dir = Z, extra: Partial<Connector> = {}): Connector => ({ kind, at, dir, side: dir === X ? Y : X, through: true, tip: true, ...extra })
const ball = (kind: 'rim' | 'tire', at: Vec3) => end(kind, at, Z, { size: 9 })

/** Turns the first shaft in it, and the others can turn. */
const BASE = '228-2560'
const BRAIN = '228-2540'
const gears = ['213', '227', '214', '215'].map((id) => `228-2500-${id}`)
const [G12, G24, G36, G60] = gears
const [SMALL, LARGE, BELT, RACK, BRACKET, IDLER] = ['163', '164', '222', '1472', '1469', '451'].map((id) => `228-2500-${id}`)
const shapes: Record<string, Connector[]> = {
  shaft: [end('shaft', [0, 0, 0]), end('shaft', [0, 0, 6.35])],
  pin: [end('pin', [0, 0, -3.175], times(Z, -1)), end('pin', [0, 0, 3.175])],
  bar: [end('hole', [-50, 0, 0]), end('hole', [50, 0, 0])],
  stub: [end('hole', [-10, 0, 0]), end('hole', [10, 0, 0])],
  half: [end('hole', [-25, 0, 0]), end('hole', [25, 0, 0])],
  arm: [0, 100, 138.1, 200].map((x) => end('hole', [x, 0, 0])),
  plate: [end('hole', [-100, 0, 0]), end('hole', [0, 0, 0]), end('hole', [120, 100, 0])],
  axle: [0, 6.35, 12.7].map((z) => end('shaft', [0, 0, z])),
  lever: [end('socket', [0, 0, 0]), end('hole', [100, 0, 0])],
  handle: [end('shaft', [0, 0, 0]), end('hole', [50, 0, 6.35])],
  flap: [end('pin', [0, 0, 0]), end('pin', [12.7, 0, 0])],
  crank: [end('shaft', [0, 0, 0]), ball('rim', [20, 0, 10])],
  rocker: [end('shaft', [0, 0, 0], X), ball('rim', [0, 0, 20])],
  link: [ball('tire', [0, 0, 0]), ball('tire', [60, 0, 20])],
  [BRAIN]: [end('pin', [0, 0, 0])],
  [IDLER]: [end('hole', [0, 0, 0]), end('hole', [100, 0, 0])], // it has 36 teeth, and here an arm
  ...Object.fromEntries([...gears, SMALL, LARGE].map((id) => [id, [end('socket', [0, 0, 0])]])),
}
/** The base comes first and is the only part that weighs anything, so it stays unless it is pulled. Without one, the first part does. `now` tells where the parts are, if not as built. */
function start(base: Connector[], parts: [string, Vec3, Quat?][], cables: Cable[] = [], now = (built: PlacedPart[]) => built) {
  const all = [...(base.length ? [[BASE, [0, 0, 0]] as [string, Vec3]] : []), ...parts]
  const shape = (id: string): Part => ({
    id, name: id, connectors: id === BASE ? base : (shapes[id] ?? []), box: [[0, 0, 0], [0, 0, 0]], normals: [], colors: [], ...(id === BASE ? { positions: [100, 0, 0, 0, 100, 0, 0, 0, 100], indices: [0, 1, 2] } : { positions: [], indices: [] }),
  })
  const placed = all.map(([part, position, rotation = NO_TURN], i): PlacedPart => ({ id: i + 1, part, position, rotation }))
  return startMotion(placed, cables, new Map(all.map(([part]) => [part, shape(part)])), now(placed))
}
/** Gears on shafts in a base. The motor turns the first. */
function train(...row: [string, Vec3][]) {
  const base = row.map(([, at], i) => end(i ? 'hole' : 'socket', at))
  return start(base, [...row.map(([, at]): [string, Vec3] => ['shaft', at]), ...row.map(([part, at]): [string, Vec3] => [part, add(at, Z, 6.35)])])
}

type Hold = Parameters<Motion['advance']>[1]
/** Lets some frames pass, or frames of so many seconds. Tells how far each part, by its id, has turned around z. */
function run(motion: Motion, frames: number | number[], holdAt: (frame: number) => Hold = () => null) {
  let before = motion.parts()
  const turned = before.map(() => 0)
  for (const [i, seconds] of (typeof frames === 'number' ? Array<number>(frames).fill(1 / 60) : frames).entries()) {
    motion.advance(seconds, holdAt(i + 1))
    const now = motion.parts()
    now.forEach((p, k) => {
      const [x, y, z, w] = compose(p.rotation, inverse(before[k].rotation))
      turned[k] += (2 * Math.atan(dot([x, y, z], Z) / w)) / RAD
    })
    before = now
  }
  return [NaN, ...turned]
}
/** Takes hold of a part at a point that far from what it turns on, and leads it around that at a few degrees a frame. */
function around(motion: Motion, id: number, middle: Vec3, arm: Vec3, degrees: number) {
  const at = motion.spotIn(id, add(middle, arm))
  return (frame: number): Hold => ({ id, at, to: add(middle, rotate(turn(Z, frame * degrees * RAD), arm)) })
}

describe('gears', () => {
  test('pass their turns on by their teeth', () => {
    const motion = train([G12, [0, 0, 0]], [G36, [25.4, 0, 0]], [G60, [76.2, 0, 0]])
    motion.switchMotor(1)
    const [, base, , , , small, idler, large] = run(motion, 60)
    expect(base).toBe(0)
    expect(small).toBeCloseTo(180, 1)
    expect(idler).toBeCloseTo(-180 / 3, 1)
    expect(large).toBeCloseTo(180 / 5, 1)
    expect(motion.ways()).toEqual(new Map([[1, 1]]))
    // Again turns it around, and then stops it.
    motion.switchMotor(1)
    expect(run(motion, 60)[5]).toBeCloseTo(-180, 1)
    expect(motion.ways()).toEqual(new Map([[1, -1]]))
    motion.switchMotor(1)
    expect(run(motion, 60)[5]).toBe(0)
    expect(motion.ways()).toEqual(new Map([[1, 0]]))
    expect(motion.advance(1 / 60, null)).toBe(false)
  })

  test('also turn from the slow end', () => {
    const motion = train([G12, [0, 0, 0]], [G60, [38.1, 0, 0]])
    const [, , , , small, large] = run(motion, 36, around(motion, 5, [38.1, 0, 0], [0, 30, 0], 5))
    expect([large, small].map(Math.round)).toEqual([180, -900])
  })

  test('that are on nothing yet turn where they are', () => {
    const motion = start([], [[G24, [0, 0, 0]], [G12, [19.05, 0, 0]]])
    expect(motion.canMove(1) && motion.canMove(2)).toBe(true)
    const [, large, small] = run(motion, 72, around(motion, 1, [0, 0, 0], [0, 10, 0], 5))
    expect([large, small].map(Math.round)).toEqual([360, -720])
    expect(distance(motion.parts()[1].position, [19.05, 0, 0])).toBeLessThan(1e-6)
  })

  test('that have fallen from their place only lie there, and the others turn without them', () => {
    const fallen: Vec3 = [-19.05, -40, 5]
    const motion = start([], [[G24, [0, 0, 0]], [G12, [19.05, 0, 0]], [G12, [-19.05, 0, 0]]], [], (built) => built.map((p) => (p.id === 3 ? { ...p, position: fallen } : p)))
    expect([1, 2, 3].map(motion.canMove)).toEqual([true, true, false])
    const [, large, small, loose] = run(motion, 72, around(motion, 1, [0, 0, 0], [0, 10, 0], 5))
    expect([large, small, loose].map(Math.round)).toEqual([360, -720, 0])
    expect(motion.parts()[2].position).toEqual(fallen)
  })

  test('turn until their teeth fit before anything moves', () => {
    const [first, second] = start([], [[G24, [0, 0, 0]], [G24, [25.4, 0, 0]]]).parts()
    const [a, b] = [first, second].map((p) => (Math.atan2(...(rotate(p.rotation, X).slice(0, 2).reverse() as [number, number])) / (2 * Math.PI)) * 24)
    // As placed, a gap is opposite a gap on the line between them.
    expect(Math.abs(a + b - Math.round(a + b))).toBeCloseTo(0.5, 2)
  })

  test('that turn freely also mesh on a shaft that is in nothing else', () => {
    const [middle, beside]: Vec3[] = [[0, 0, 0], [25.4, 0, 0]]
    const motion = start([end('socket', middle)], [['shaft', middle], [G12, add(middle, Z, 6.35)], [IDLER, add(beside, Z, 6.35)], ['shaft', beside]])
    motion.switchMotor(1)
    const [, , , small, idler] = run(motion, 60)
    expect([small, idler].map(Math.round)).toEqual([180, -60])
  })

  test('keep every axle where the teeth take it, also one 25 times as fast in uneven frames', () => {
    const at = [0, 38.1, 76.2].map((x): Vec3 => [x, 0, 0])
    const motion = start([end('socket', at[0]), end('hole', at[1]), end('hole', at[2])], [
      ...at.map((spot): [string, Vec3] => ['axle', spot]), [G60, add(at[0], Z, 6.35)], [G12, add(at[1], Z, 6.35)], [G60, add(at[1], Z, 12.7)], [G12, add(at[2], Z, 12.7)],
    ])
    motion.switchMotor(1)
    const [, , slow, , fast] = run(motion, Array.from({ length: 200 }, (_, i) => [0, 0.005, 1 / 60, 0.03, 0.05][(i * 7) % 11 % 5]))
    expect(Math.cos((fast - 25 * slow) * RAD)).toBeCloseTo(1, 4)
  })

  test('do not skip when the arm they turn swings fast', () => {
    const beside: Vec3 = [38.1, 0, 0]
    const motion = start([end('hole', [0, 0, 0]), end('socket', beside)], [
      ['axle', [0, 0, 0]], [G60, [0, 0, 6.35]], ['lever', [0, 0, 12.7]], ['pin', [100, 0, 15.875]], ['bar', [150, 0, 19.05]], ['shaft', beside], [G12, add(beside, Z, 6.35)],
    ])
    const by = run(motion, 12, around(motion, 4, [0, 0, 0], [100, 0, 12.7], 15))
    expect([4, 8].map((id) => Math.round(by[id]))).toEqual([180, -900])
  })

  test('in a triangle lock, and stall the motor', () => {
    const [one, two, three]: Vec3[] = [[0, 0, 0], [12.7, 0, 0], [6.35, 11, 0]]
    const free = train([G12, one], [G12, two])
    const locked = train([G12, one], [G12, two], [G12, three])
    for (const [motion, isLocked] of [[free, false], [locked, true]] as const) {
      const gear = isLocked ? 5 : 4
      const built = motion.parts()
      expect(motion.canMove(gear)).toBe(true)
      expect(motion.isStuck(gear, [0, 5, 6.35])).toBe(isLocked)
      if (isLocked) expect(motion.parts()).toEqual(built)
      motion.switchMotor(1)
      expect(Math.abs(run(motion, 30)[gear]) < 2).toBe(isLocked)
      expect(motion.isStalled()).toBe(isLocked)
    }
  })
})

test.each([['the same size', LARGE, 1], ['half the size', SMALL, 2]])('an arm loose on the shaft of a motor goes its own way, with a belt from there to a pulley of %s on it', (_, pulley, rate) => {
  const [pivot, far]: Vec3[] = [[0, 0, 0], [100, 0, 6.35]]
  const belt: Cable = { id: 9, ends: [{ part: 4, port: 0 }, { part: 5, port: 0 }], rope: BELT }
  const motion = start([end('socket', pivot)], [['shaft', pivot], [IDLER, add(pivot, Z, 6.35)], [LARGE, add(pivot, Z, 6.35)], [pulley, far], ['shaft', far]], [belt])
  // Led by hand, it leaves the shaft where it is, and the pulley on it rolls around that.
  const led = run(motion, 20, around(motion, 3, pivot, [100, 0, 6.35], 3))
  for (const [id, by] of [[2, 0], [3, 60], [4, 0], [5, 60 - 60 * rate]]) expect(led[id]).toBeCloseTo(by, 0)
  const wound = run(motion, 60, around(motion, 4, pivot, [0, 10, 6.35], 3))
  for (const [id, by] of [[3, 0], [4, 180], [5, 180 * rate]]) expect(wound[id]).toBeCloseTo(by, 0)
  motion.switchMotor(1)
  const driven = run(motion, 180)
  for (const [id, by] of [[2, 540], [3, 0], [4, 540], [5, 540 * rate]]) expect(driven[id]).toBeCloseTo(by, 0)
})

test('an arm loose on the shaft of a motor stays, with gears at its end that speed up and a beam that hangs on it', () => {
  const [pivot, far, last]: Vec3[] = [[0, 0, 0], [100, 0, 6.35], [138.1, 0, 6.35]]
  const belt: Cable = { id: 9, ends: [{ part: 4, port: 0 }, { part: 5, port: 0 }], rope: BELT }
  const motion = start([end('socket', pivot)], [
    ['shaft', pivot], ['arm', add(pivot, Z, 6.35)], [LARGE, add(pivot, Z, 6.35)], [LARGE, far], ['shaft', far], [G60, add(far, Z, 6.35)], ['shaft', last], [G12, add(last, Z, 6.35)],
    ['pin', [200, 0, 9.525]], ['bar', [250, 0, 12.7]],
  ], [belt])
  motion.switchMotor(1)
  const by = run(motion, 300)
  for (const [id, degrees] of [[3, 0], [5, 900], [9, -4500], [11, 0]]) expect(by[id]).toBeCloseTo(degrees, 0)
})

describe('a motor', () => {
  test('is not stuck while a hand holds it back', () => {
    const motion = train([G12, [0, 0, 0]], [G36, [25.4, 0, 0]])
    motion.switchMotor(1)
    const far: Vec3 = [0, 400, 6.35] // on a long lever
    for (let i = 0; i < 30; i++) {
      motion.advance(1 / 60, { id: 4, at: far, to: far })
      expect(motion.isStalled()).toBe(false)
    }
    const by = run(motion, 1)
    expect(by[4]).toBeGreaterThan(2) // and goes on once it is let go
  })

  test('that is off turns along with one that runs', () => {
    const sockets = [[0, 0, 0], [12.7, 0, 0]] as Vec3[]
    const motion = start(sockets.map((at) => end('socket', at)), sockets.flatMap((at): [string, Vec3][] => [['shaft', at], [G12, add(at, Z, 6.35)]]))
    motion.switchMotor(1)
    const [, , , one, , other] = run(motion, 60)
    expect([one, other].map(Math.round)).toEqual([180, -180])
    expect(motion.isStalled()).toBe(false)
  })

  test('that is off holds its arm, while another drives a belt along it', () => {
    const [pivot, below, far]: Vec3[] = [[0, 0, 0], [0, -25.4, 0], [100, 0, 6.35]]
    const belt: Cable = { id: 9, ends: [{ part: 6, port: 0 }, { part: 7, port: 0 }], rope: BELT }
    const motion = start([end('socket', pivot), end('socket', below)], [
      ['shaft', pivot], ['shaft', below], [IDLER, add(pivot, Z, 6.35)], [G12, add(below, Z, 6.35)],
      [LARGE, add(pivot, Z, 6.35)], [SMALL, far], ['shaft', far],
    ], [belt])
    motion.switchMotor(1)
    const [, , , , arm, , large, small] = run(motion, 600)
    expect([large, small].map(Math.round)).toEqual([1800, 3600])
    expect(Math.abs(arm)).toBeLessThan(0.01)
  })
})

describe('linkages', () => {
  /** Two cranks joined by a rod: each has a hole for the pin of the rod, and stands on a pin in the base. */
  const [LEFT, RIGHT]: Vec3[] = [[0, 0, 0], [100, 0, 0]]
  const along = (way: Vec3) => turn(Z, Math.atan2(way[1], way[0]))
  const UP = along(Y)
  const parallelogram = () =>
    start([end('hole', LEFT), end('hole', RIGHT)], [
      ['bar', [0, 50, 6.35], UP], ['bar', [100, 50, 6.35], UP], ['bar', [50, 100, 12.7]],
      ['pin', [0, 0, 3.175]], ['pin', [100, 0, 3.175]], ['pin', [0, 100, 9.525]], ['pin', [100, 100, 9.525]],
    ])

  test('keep their shape all the way around, also where they could go either way', () => {
    // At 90 and 270 degrees all bars are in line. Some of these land on that, some just before or after it.
    for (const degrees of [1, 3, 5, 9, 2.9999, 3.0003, 4.9998, 9.003, -3, -7.3]) {
      const motion = parallelogram()
      const [, , left, right, rod] = run(motion, Math.round(400 / Math.abs(degrees)), around(motion, 2, LEFT, [0, 100, 0], degrees))
      expect(Math.round(left / degrees), `${degrees} degrees at a time`).toBe(Math.round(400 / Math.abs(degrees)))
      expect(right, `${degrees} degrees at a time`).toBeCloseTo(left, 1)
      expect(Math.abs(rod)).toBeLessThan(0.1)
    }
  })

  test.each<[Vec3, Vec3]>([[[500, 500, 80], [70.7107, 70.7107, 6.35]], [[500, 0, 0], [100, 0, 6.35]]])('follow the pointer to %j as far as they reach, but not off their pins', (to, nearest) => {
    const motion = parallelogram()
    const at: Vec3 = [0, 100, 6.35]
    run(motion, 60, () => ({ id: 2, at, to }))
    const bar = motion.parts()[1]
    expect(distance(add(bar.position, rotate(bar.rotation, [50, 0, 0])), nearest)).toBeLessThan(0.05)
    // From there they can be moved again.
    expect(motion.isStuck(2, at)).toBe(false)
  })

  test('stay parallel over the top, but arms side by side let what is between them turn', () => {
    // The bar in between has a pin to each arm, on one line, and carries a loose shaft at its other end. So does the base.
    const holes = [end('hole', [0, 0, 0]), end('hole', [0, 0, 25.4]), end('hole', [0, 50, 0])]
    const motion = start(holes, [
      ['bar', [50, 0, 6.35]], ['bar', [50, 0, 19.05]], ['bar', [150, 0, 12.7]], ['shaft', [200, 0, 12.7]],
      ['pin', [0, 0, 3.175]], ['pin', [0, 0, 22.225]], ['pin', [100, 0, 9.525]], ['pin', [100, 0, 15.875]], ['shaft', [0, 50, 0]],
    ])
    const by = run(motion, 20, around(motion, 4, [100, 0, 12.7], [50, 0, 0], 3))
    expect([2, 3, 4].map((id) => Math.round(by[id]))).toEqual([0, 0, 60])
  })

  test.each([['the same way', 1], ['crosswise', -1]])('run by a motor stay as they were built in uneven frames, with the arm turning %s', (_, way) => {
    // Frames that end just before or after half a turn, where all bars are in line.
    for (const [degrees, frames] of [[174.6, [0.03, 0.005]], [163.4, [0.03, 0.03, 0.03]]] as [number, number[]][]) {
      const tip = rotate(turn(Z, degrees * RAD), [50, 0, 0])
      const level = add(RIGHT, tip)
      const far = way > 0 ? level : add(level, flatten(add(level, tip, -1), unit(add(RIGHT, tip, -1))), -2)
      const [rod, arm] = [add(far, tip, -1), add(far, RIGHT, -1)]
      const motion = start([end('socket', LEFT), end('hole', RIGHT)], [
        ['handle', LEFT, along(tip)], ['bar', add(add(tip, rod, 0.5), Z, 12.7), along(rod)], ['half', add(add(RIGHT, arm, 0.5), Z, 6.35), along(arm)],
        ['pin', add(RIGHT, Z, 3.175)], ['pin', add(tip, Z, 9.525)], ['pin', add(far, Z, 9.525)],
      ])
      motion.switchMotor(1)
      const left = 2 - frames.reduce((sum, v) => sum + v, 0)
      const by = run(motion, [...frames, ...Array<number>(40).fill(left / 40)])
      expect([2, 4].map((id) => Math.round(by[id])), `${degrees}`).toEqual([360, 360 * way])
    }
  })

  test.each([['the base', false], ['a plate that swings', true]])('move from where they were built exactly in line, on %s', (_, swings) => {
    const [up, back]: Vec3[] = [[0, 100, 0], [-100, 0, 0]]
    const start4 = () =>
      start(swings ? [end('hole', add(back, Z, -6.35))] : [end('hole', LEFT), end('hole', [120, 100, 0])], [
        ['stub', [10, 0, 6.35]], ['bar', [70, 0, 12.7]], ['bar', add([120, 0, 6.35], up, 0.5), UP],
        ['pin', [0, 0, 3.175]], ['pin', [120, 100, 3.175]], ['pin', [20, 0, 9.525]], ['pin', [120, 0, 9.525]],
        ...(swings ? [['plate', LEFT], ['pin', add(back, Z, -3.175)]] as [string, Vec3][] : []),
      ])
    const at: Vec3 = [120, 0, 6.35]
    // Straight towards what the plate swings on, which doesn't turn that.
    const motion = start4()
    expect(motion.isStuck(4, at)).toBe(false)
    expect(run(motion, 10, () => ({ id: 4, at, to: [90, 0, 6.35] }))[4]).toBeLessThan(-15)
    for (let degrees = -0.05; degrees < 0.05; degrees += 0.001) {
      const beside = start4()
      run(beside, 1, around(beside, 2, LEFT, [20, 0, 6.35], degrees))
      expect(beside.isStuck(4, at), `${degrees} degrees from in line`).toBe(false)
    }
  })

  test('can be pushed back from the end of their way', () => {
    // A short crank and a rod move a long arm. Where that goes no further, these two are in line.
    const [lean, up]: Vec3[] = [[40, 91.6515, 0], [-40, 91.6515, 0]]
    const motion = start([end('hole', LEFT), end('hole', RIGHT)], [
      ['stub', [10, 0, 6.35]], ['bar', add([20, 0, 12.7], lean, 0.5), along(lean)], ['bar', add([100, 0, 6.35], up, 0.5), along(up)],
      ['pin', [0, 0, 3.175]], ['pin', [100, 0, 3.175]], ['pin', [20, 0, 9.525]], ['pin', add([100, 0, 9.525], up)],
    ])
    const at = add([100, 0, 6.35], up)
    for (const to of [[400, 60, 6.35], [-300, 60, 6.35]] as Vec3[]) {
      run(motion, 60, () => ({ id: 4, at, to }))
      const arm = motion.parts()[3]
      expect(motion.isStuck(4, motion.spotIn(4, add(arm.position, rotate(arm.rotation, [50, 0, 0])))), `${to}`).toBe(false)
    }
  })

  test('with balls also move out of their plane', () => {
    const motion = start([end('socket', [0, 0, 0]), end('hole', [80, 0, 10], X)], [['crank', [0, 0, 0]], ['rocker', [80, 0, 10]], ['link', [20, 0, 10]]])
    const [, , crank] = run(motion, 10, around(motion, 2, [0, 0, 0], [20, 0, 10], 1))
    expect(crank).toBeCloseTo(10, 1)
    // Both balls stay as far apart as the link is long.
    const lean = Math.asin(-rotate(motion.parts()[2].rotation, Z)[1]) / RAD
    const [a, b] = [rotate(turn(Z, 10 * RAD), [20, 0, 10]), add([80, 0, 10], rotate(turn(X, lean * RAD), [0, 0, 20]))]
    expect(Math.abs(lean)).toBeGreaterThan(15)
    expect(distance(a, b)).toBeCloseTo(Math.hypot(60, 20), 2)
  })
})

describe('racks', () => {
  test('slide in their bracket to its end, and turn a gear', () => {
    const motion = start([], [[BRACKET, [0, 0, 0]], [RACK, [0, 0, 0]], [G12, [0, 9.525, 0]]])
    expect([1, 2, 3].map((id) => motion.canMove(id))).toEqual([true, true, true])
    const slide = (by: number) => (frame: number): Hold => ({ id: 2, at: [0, 0, 0], to: [by * frame, 9, -4] })
    const [, , , gear] = run(motion, 10, slide(2))
    expect(motion.parts()[1].position[0]).toBeCloseTo(20, 1)
    expect(gear).toBeCloseTo((20 / (76.2 / 23)) * 30, 0) // a twelfth of a turn for each tooth
    run(motion, 10, slide(6))
    expect(distance(motion.parts()[1].position, [23.2, 0, 0])).toBeLessThan(0.01)
    run(motion, 10, slide(-6))
    expect(distance(motion.parts()[1].position, [-23.2, 0, 0])).toBeLessThan(0.01)
    expect(motion.isStuck(2, [0, 0, 0])).toBe(false)
  })

  test('that are on nothing yet slide until the gear is at their end', () => {
    const motion = start([], [[RACK, [0, 0, 0]], [G12, [0, 9.525, 0]]])
    run(motion, 240, around(motion, 2, [0, 9.525, 0], [0, 5, 0], 5))
    expect(Math.abs(motion.parts()[0].position[0])).toBeCloseTo(34, 1)
  })
})

test('what shares nothing but a shaft turns on it by itself', () => {
  const motion = start([end('socket', [0, 0, 0])], [['shaft', [0, 0, 0]], ['bar', [50, 0, 6.35]]])
  motion.switchMotor(1)
  expect(run(motion, 60).slice(2).map(Math.round)).toEqual([180, 0])
})

test.each([false, true])('what is loose on a shaft that gears turn stays, with the shaft the other way round: %s', (isOver) => {
  const beside: Vec3 = [25.4, 0, 0]
  const motion = start([end('socket', [0, 0, 0]), end('hole', beside)], [
    ['shaft', [0, 0, 0]], [G12, [0, 0, 6.35]], isOver ? ['shaft', add(beside, Z, 6.35), turn(X, Math.PI)] : ['shaft', beside], ['bar', add(beside, [50, 0, 6.35])], [G36, add(beside, Z, 6.35)],
  ])
  motion.switchMotor(1)
  const [, , , , , bar, gear] = run(motion, 60)
  expect([bar, gear].map(Math.round)).toEqual([0, -60])
})

test('what has its pins side by side turns on one of them', () => {
  const motion = start([end('hole', [0, 0, 0])], [['flap', [0, 0, 0]]])
  expect(run(motion, 20, around(motion, 2, [0, 0, 0], [12.7, 0, 0], 3))[2]).toBeCloseTo(60, 1)
})

describe('whatever is pulled moves and the rest stays', () => {
  test.each<[string, number]>([['pin', 3.175], ['shaft', 0]])('of two beams on a %s', (middle, z) => {
    const motion = start([], [['bar', [50, 0, 0]], ['bar', [50, 0, 6.35]], [middle, [0, 0, z]]])
    for (const [id, other] of [[1, 2], [2, 1]]) {
      expect(motion.isStuck(id, motion.spotIn(id, [20, 0, 0]))).toBe(false)
      const by = run(motion, 10, around(motion, id, [0, 0, 0], [20, 0, 0], 3))
      expect(by[id]).toBeCloseTo(30, 1)
      expect(by[other]).toBeCloseTo(0, 1)
    }
  })

  test('but not the base of a robot, nor what holds a motor that runs', () => {
    const holes = [end('socket', [0, 0, 0]), end('hole', [50, 0, 0])]
    const motion = start(holes, [['shaft', [0, 0, 0]]])
    expect(motion.canMove(1)).toBe(true)
    motion.switchMotor(1)
    expect(motion.canMove(1)).toBe(false)
    const [, base, shaft] = run(motion, 60, around(motion, 1, [0, 0, 0], [20, 0, 0], 3)) // it may be held already when the motor starts
    expect([base, shaft].map(Math.round)).toEqual([0, 180])
    expect(start(holes, [['shaft', [0, 0, 0]], [BRAIN, [50, 0, 0]]]).canMove(1)).toBe(false)
  })
})

test('what turns on a sloping line goes on until it is where it is pulled', () => {
  for (const line of [[0.6, 0.8, 0], [0.8, 0, 0.6]] as Vec3[]) {
    const tilt = turnBetween(Z, line)
    const motion = start([end('hole', [0, 0, 0], line)], [['bar', rotate(tilt, [50, 0, 6.35]), tilt], ['pin', rotate(tilt, [0, 0, 3.175]), tilt]])
    const at = rotate(tilt, [100, 0, 6.35])
    const to = rotate(turn(line, 135 * RAD), at)
    let frames = 0
    while (motion.advance(1 / 60, { id: 2, at, to }) && frames < 60) frames++
    const bar = motion.parts()[1]
    expect(distance(add(bar.position, rotate(bar.rotation, [50, 0, 0])), to), `around ${line}`).toBeLessThan(0.1)
    expect(frames).toBeLessThan(60)
  }
})

test.each([['as the first', NO_TURN], ['the other way round', turn(X, Math.PI)]])('a belt turns both pulleys by the size of their grooves, the second put on %s', (_, rotation) => {
  const at: Vec3[] = [[0, 0, 0], [38.1, 0, 0]]
  const belt: Cable = { id: 9, ends: [{ part: 4, port: 0 }, { part: 5, port: 0 }], rope: BELT }
  const motion = start([end('socket', at[0]), end('hole', at[1])], [['shaft', at[0]], ['shaft', at[1]], [SMALL, add(at[0], Z, 6.35)], [LARGE, add(at[1], Z, 6.35), rotation]], [belt])
  motion.switchMotor(1)
  const [, , , , small, large] = run(motion, 600)
  expect(small).toBeCloseTo(1800, 1)
  expect(large).toBeCloseTo(900, 1)
})

test('a belt turns pulleys that are on nothing yet', () => {
  const motion = start([], [[SMALL, [0, 0, 0]], [LARGE, [38.1, 0, 0]]], [{ id: 9, ends: [{ part: 1, port: 0 }, { part: 2, port: 0 }], rope: BELT }])
  const [, small, large] = run(motion, 30, around(motion, 1, [0, 0, 0], [0, 5, 0], 6))
  expect([small, large].map(Math.round)).toEqual([180, 90])
})

test('gears that first turn a little until their teeth fit still drive a belt', () => {
  const at: Vec3[] = [[0, 0, 0], [38.1, 0, 0], [138.1, 0, 0]]
  const belt: Cable = { id: 9, ends: [{ part: 7, port: 0 }, { part: 8, port: 0 }], rope: BELT }
  const motion = start([end('socket', at[0]), end('hole', at[1]), end('hole', at[2])], [
    ...at.map((spot): [string, Vec3] => ['shaft', spot]), [G12, add(at[0], Z, 6.35)], [G60, add(at[1], Z, 6.35)], [LARGE, add(at[1], Z, 6.35)], [LARGE, add(at[2], Z, 6.35)],
  ], [belt])
  const built = motion.parts()
  expect(Math.abs(built[5].rotation[2])).toBeGreaterThan(0.01) // the large gear had to turn
  motion.switchMotor(1)
  const [, , , , , small, large, , far] = run(motion, 60)
  expect(small).toBeCloseTo(180, 1)
  expect([large, far].map((v) => v.toFixed(1))).toEqual(['-36.0', '-36.0'])
})

test('a belt along an arm turns the far pulley as the arm swings, by how much the pulleys differ', () => {
  const far: Vec3 = [100, 0, 6.35]
  const belt: Cable = { id: 9, ends: [{ part: 4, port: 0 }, { part: 5, port: 0 }], rope: BELT }
  const motion = start([end('socket', [0, 0, 0])], [['shaft', [0, 0, 0]], ['bar', [50, 0, 6.35]], [SMALL, [0, 0, 6.35]], [LARGE, far], ['shaft', far]], [belt])
  const [, , , arm, small, large] = run(motion, 20, around(motion, 3, [0, 0, 0], far, 3))
  expect(arm).toBeCloseTo(60, 0)
  expect(2 * large - small).toBeCloseTo(arm, 0) // one pulley is twice as large as the other
})

test('parts that hold on to each other in more than one place stay together', () => {
  const holes = [end('hole', [0, 0, 0]), end('hole', [100, 0, 0])]
  const motion = start(holes, [['bar', [50, 0, 6.35]], ['pin', [0, 0, 3.175]], ['pin', [100, 0, 3.175]]])
  expect(motion.canMove()).toBe(false)
  expect(motion.canMove(2)).toBe(false)
})
