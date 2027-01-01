import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { startMotion, type Motion } from '../../src/core/motion.ts'
import type { Part } from '../../src/core/part.ts'
import { parseProject, type PlacedPart } from '../../src/core/project.ts'
import { findJoints, inWorld } from '../../src/core/snap.ts'
import { add, compose, distance, dot, inverse, NO_TURN, rotate, turn, type Quat, type Vec3 } from '../../src/core/vec.ts'

// The VEX files stay off git, so these checks only run where the parts have been converted.
const folder = 'vex-cad/parts'
const shapesOf = (parts: PlacedPart[]) =>
  new Map([...new Set(parts.map((p) => p.part))].map((id): [string, Part] => [id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))]))
function open(file: string) {
  const { parts, cables = [] } = parseProject(readFileSync(file, 'utf8'))
  const library = shapesOf(parts)
  return { parts, library, motion: startMotion(parts, cables, library) }
}
const [X, Y, Z]: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
const lay = (id: number, part: string, position: Vec3, rotation = NO_TURN): PlacedPart => ({ id, part: `228-2500-${part}`, position, rotation })

/** Lets some frames pass, and adds up how far each part turns, in degrees. Which way is up to `axis`. */
function run(motion: Motion, frames: number, axis: Vec3, holdAt: (frame: number) => Parameters<Motion['advance']>[1] = () => null) {
  const turned = new Map<number, number>()
  let before = motion.parts()
  for (let i = 1; i <= frames; i++) {
    motion.advance(1 / 60, holdAt(i))
    const now = motion.parts()
    now.forEach((p, k) => {
      const [x, y, z, w] = compose(p.rotation, inverse(before[k].rotation))
      turned.set(p.id, (turned.get(p.id) ?? 0) + (2 * Math.atan(dot([x, y, z], axis) / w) * 180) / Math.PI)
    })
    before = now
  }
  return (id: number) => turned.get(id)!
}

/** How much further apart any two joined parts are than they were built. The links of a chain come to a sprocket and go again. */
function widest(parts: PlacedPart[], now: PlacedPart[], library: Map<string, Part>) {
  const spots = (list: PlacedPart[]) => {
    const byId = new Map(list.map((p) => [p.id, p]))
    return ([id, own]: [number, number]) => inWorld(library.get(byId.get(id)!.part)!.connectors[own], byId.get(id)!)
  }
  const [built, moved] = [spots(parts), spots(now)]
  return Math.max(...findJoints(parts, library).filter(({ male, female }) => !built(male).lean && !built(female).lean).map(({ male, female }) => distance(moved(male).at, moved(female).at) - distance(built(male).at, built(female).at)))
}

describe.skipIf(!existsSync(folder))('motion', () => {
  // Half a turn of a motor, and how far that takes the parts, by their ids.
  test.each<[string, number, Vec3, Record<string, number>]>([
    ['clawbot', 20, Z, { 15: -180 }],
    ['clawbot', 53, Z, { 68: 180, 70: -60, 63: -60, 159: 0 }], // 12 teeth on 36 lift the arm, and the claw stays level
    ['clawbot', 159, Y, { 164: 180, 173: -180 }], // the claw
    ['clawbot-gen1', 2, Z, { 10: 180, 20: -180, 22: 180 }], // both wheels of a side, with a gear in between
    ['clawbot-gen1', 114, Z, { 150: -180, 246: 36, 271: 36 }], // 12 teeth on 60 lift the arm, with the tires that only sit in its claw
  ])('%s, motor %i', (robot, motor, axis, turns) => {
    const { parts, library, motion } = open(`src/demos/${robot}.json`)
    const before = structuredClone(parts)
    motion.switchMotor(motor)
    const by = run(motion, 60, axis)
    for (const [id, degrees] of Object.entries(turns)) expect(by(Number(id)), `part ${id}`).toBeCloseTo(degrees, 0)
    expect(widest(parts, motion.parts(), library)).toBeLessThan(0.02)
    expect(motion.isStalled()).toBe(false)
    expect(parts).toEqual(before)
  })

  test('the claw stays level when a gear of its arm is pulled over the top', () => {
    const { parts, library, motion } = open('src/demos/clawbot.json')
    const [GEAR, PLATE] = [70, 79]
    const at = add(parts.find((p) => p.id === GEAR)!.position, [3, 7, 9])
    const spot = motion.spotIn(GEAR, at)
    const by = run(motion, 25, Z, (frame) => ({ id: GEAR, at: spot, to: add(at, [2, -3, 1], frame) }))
    expect(Math.abs(by(GEAR))).toBeGreaterThan(60)
    expect(by(PLATE)).toBeCloseTo(0, 1)
    expect(widest(parts, motion.parts(), library)).toBeLessThan(0.02)
  })

  test('all joints stay together while an arm with many gears is pulled and then held still', () => {
    const { parts, library, motion } = open('src/demos/clawbot-gen1.json')
    const at = add(parts.find((p) => p.id === 249)!.position, [3, -4, 5])
    const spot = motion.spotIn(249, at)
    for (let i = 1; i <= 30; i++) {
      run(motion, 1, Z, () => ({ id: 249, at: spot, to: add(at, [4, 3, 2], Math.min(i, 20)) }))
      expect(widest(parts, motion.parts(), library), `frame ${i}`).toBeLessThan(0.02)
    }
  })

  test('a sprocket pulls the chain along, and the chain the other sprocket', () => {
    const { parts, library, motion } = open('e2e/chain-drive.json')
    const [PULLED, OTHER, LINK] = [5, 6, 100]
    const middle = parts.find((p) => p.id === PULLED)!.position
    const onTeeth = (list: PlacedPart[]) => findJoints(list, library).filter(({ male, female }) => [male, female].some(([id]) => id === PULLED || id === OTHER)).length
    const links = parts.filter((p) => p.id >= LINK)
    const at = motion.spotIn(PULLED, add(middle, [0, 12, 0]))
    let frames = 0
    // Each time a sixteenth of a turn, which is one tooth, in three steps.
    for (let tooth = 1; tooth <= 20; tooth++) {
      const by = run(motion, 3, Z, () => ({ id: PULLED, at, to: add(middle, rotate(turn(Z, (++frames * -7.5 * Math.PI) / 180), [0, 12, 0])) }))
      for (const id of [PULLED, OTHER]) expect(by(id)).toBeCloseTo(-22.5, 1)
      const now = motion.parts()
      expect(onTeeth(now)).toBe(onTeeth(parts))
      // Every link is where the one ahead of it was. They are numbered the other way around.
      const ahead = (i: number) => links[(i - tooth + links.length) % links.length].position
      for (const [i, link] of links.entries()) expect(distance(now.find((p) => p.id === link.id)!.position, ahead(i))).toBeLessThan(0.05)
    }
  })

  // Its sprockets can't tell how often they have gone around, so the links tell where the chain is.
  test('chain goes on from where it has run to', () => {
    const { parts, library, motion } = open('e2e/chain-drive.json')
    const [PULLED, LINK] = [5, 100]
    const middle = parts.find((p) => p.id === PULLED)!.position
    const lead = (motion: Motion) => {
      const at = motion.spotIn(PULLED, add(middle, [0, 12, 0]))
      return (frame: number) => ({ id: PULLED, at, to: add(middle, rotate(turn(Z, (frame * -7.5 * Math.PI) / 180), [0, 12, 0])) })
    }
    // Most of a turn, by a tooth in three steps.
    run(motion, 35, Z, lead(motion))
    const left = motion.parts()
    const next = startMotion(parts, [], library, left)
    for (const [i, p] of next.parts().entries()) expect(distance(p.position, left[i].position), `part ${p.id}`).toBeLessThan(0.05)

    run(next, 3, Z, lead(next))
    const links = left.filter((p) => p.id >= LINK)
    // Every link is where the one ahead of it was. They are numbered the other way around.
    for (const [i, link] of links.entries()) expect(distance(next.parts().find((p) => p.id === link.id)!.position, links.at(i - 1)!.position)).toBeLessThan(0.05)
  })

  test('what is on a link goes with it, also if it was placed first', () => {
    const { parts } = parseProject(readFileSync('e2e/chain-drive.json', 'utf8'))
    const [chain, link] = [parts.filter((p) => p.id !== 100), { ...parts.find((p) => p.id === 100)!, part: '228-2500-231' }]
    const flap = lay(1000, '240', add(link.position, rotate(link.rotation, [-1.49, 7.42, -18.9])), link.rotation)
    const all = [flap, link, ...chain]
    const library = shapesOf(all)
    const motion = startMotion(all, [], library)
    const middle = parts.find((p) => p.id === 5)!.position
    const at = motion.spotIn(5, add(middle, [0, 12, 0]))
    run(motion, 24, Z, (frame) => ({ id: 5, at, to: add(middle, rotate(turn(Z, (frame * 5 * Math.PI) / 180), [0, 12, 0])) }))
    expect(distance(motion.parts()[0].position, flap.position)).toBeGreaterThan(20)
    expect(widest(all, motion.parts(), library)).toBeLessThan(0.02)
  })

  test.each([1, 2])('a conveyor takes its slats along on two chains, with %i pins in each pad', (pins) => {
    const { parts: first } = parseProject(readFileSync('e2e/chain-drive.json', 'utf8'))
    const APART: Vec3 = [0, 0, 63.5]
    const twice = (p: PlacedPart, part: string) => [0, 1].map((k): PlacedPart => ({ ...p, id: p.id + 1000 * k, part: `228-2500-${part}`, position: add(p.position, APART, k) }))
    const parts = first.filter((p) => p.id < 100).flatMap((p) => (p.id === 5 || p.id === 6 ? twice(p, '233') : p.id > 2 ? [lay(p.id, '260', add(p.position, [0, 0, 31.75]))] : p.id === 1 ? [p] : [lay(2, '046', [6.35, 25.4, 88.9])]))
    for (const link of first.filter((p) => p.id >= 100)) {
      const hasSlat = link.id % 16 === 0
      const pads = twice(link, hasSlat ? '231' : '230')
      const on = (id: number, part: string, at: Vec3, rotation: Quat, { position, rotation: own } = link) => lay(id, part, add(position, rotate(own, at)), compose(own, rotation))
      parts.push(...pads)
      if (hasSlat) parts.push(on(link.id + 2000, '006', add([0, 12.7, 0], rotate(inverse(link.rotation), APART), 0.5), turn(X, -Math.PI / 2)), ...pads.flatMap((pad) => [-6.35, 6.35].slice(0, pins).map((x, i) => on(pad.id + 3000 + 2000 * i, '060', [x, 9.525, 0], turn(X, -Math.PI / 2), pad))))
    }
    const library = shapesOf(parts)
    const motion = startMotion(parts, [], library)
    const middle = parts.find((p) => p.id === 5)!.position
    const at = motion.spotIn(5, add(middle, [0, 12, 0]))
    const by = run(motion, 24, Z, (frame) => ({ id: 5, at, to: add(middle, rotate(turn(Z, (frame * 5 * Math.PI) / 180), [0, 12, 0])) }))
    expect([5, 6, 1005, 1006].map((id) => Math.round(by(id)))).toEqual([120, 120, 120, 120])
    expect(widest(parts, motion.parts(), library)).toBeLessThan(0.02)
    expect(motion.canMove(parts.find((p) => p.part === '228-2500-006')!.id)).toBe(false)
  })

  test('gears that first turn a little until their teeth fit take the chain behind them along', () => {
    const { parts: drive } = parseProject(readFileSync('e2e/chain-drive.json', 'utf8'))
    const [NEAR, FAR, LARGE, SMALL, LINK] = [5, 6, 7, 8, 100]
    const parts = [...drive, lay(LARGE, '215', [-76.2, 31.75, 12.7]), lay(SMALL, '213', [-38.1, 31.75, 12.7]), lay(9, '120', [-38.1, 31.75, 3.175])]
    const motion = startMotion(parts, [], shapesOf(parts))
    const middle = parts.find((p) => p.id === NEAR)!.position
    /** Where a link that lies on the sprocket is, as seen from that. */
    const seen = (list: PlacedPart[]) => {
      const [wheel, link] = [NEAR, LINK].map((id) => list.find((p) => p.id === id)!)
      return rotate(inverse(wheel.rotation), add(link.position, wheel.position, -1))
    }
    const start = motion.parts()
    expect(start.find((p) => p.id === NEAR)!.rotation).not.toEqual(NO_TURN)
    expect(distance(seen(start), seen(parts))).toBeLessThan(0.05)
    const at = motion.spotIn(SMALL, [-38.1, 40, 12.7])
    const by = run(motion, 40, Z, (frame) => ({ id: SMALL, at, to: add([-38.1, 31.75, 12.7], rotate(turn(Z, (frame * 5 * Math.PI) / 180), [0, 8.25, 0])) }))
    expect([SMALL, LARGE, NEAR, FAR].map((id) => Math.round(by(id)))).toEqual([200, -40, -40, -40])
    expect(middle).toEqual(motion.parts().find((p) => p.id === NEAR)!.position)
  })

  test('a sprocket that only sits in the chain yet turns with it', () => {
    const { parts: drive } = parseProject(readFileSync('e2e/chain-drive.json', 'utf8'))
    const parts = drive.filter((p) => p.id >= 5) // without the plates and the shafts
    const motion = startMotion(parts, [], shapesOf(parts))
    const at = motion.spotIn(5, [-76.2, 43.75, 0])
    const by = run(motion, 18, Z, (frame) => ({ id: 5, at, to: add([-76.2, 31.75, 0], rotate(turn(Z, (frame * 5 * Math.PI) / 180), [0, 12, 0])) }))
    expect([5, 6].map((id) => Math.round(by(id)))).toEqual([90, 90])
  })

  test('a tread belt turns both of its wheels', () => {
    const [PLATE, SHAFT, HUB, BELT] = ['046', '120', '1950', '1960-1950']
    const spots: Vec3[] = [[-38.1, 31.75, 0], [38.1, 31.75, 0]]
    const parts = [
      lay(1, PLATE, [6.35, 25.4, -19.05]),
      ...spots.flatMap((at, i) => [lay(2 + i, SHAFT, add(at, [0, 0, 3.175])), lay(4 + i, HUB, at)]),
      lay(6, BELT, [0, 31.75, -9.525]), // on the rims of the hubs, which are off their middle
    ]
    const motion = startMotion(parts, [], shapesOf(parts))
    const at = motion.spotIn(4, add(spots[0], [0, 10, 0]))
    const by = run(motion, 18, Z, (frame) => ({ id: 4, at, to: add(spots[0], rotate(turn(Z, (frame * 5 * Math.PI) / 180), [0, 10, 0])) }))
    expect([4, 5, 6].map((id) => Math.round(by(id)))).toEqual([90, 90, 0])
  })

  // The first is turned a fifth of the way around.
  test.each<[string, string, string, Vec3, Quat, Vec3, number]>([
    ['a ring', '247', '213', [25.4, 0, 0], NO_TURN, Z, 360],
    ['a crown gear', '218', '213', [19.05, 0, -9.525], turn(Y, Math.PI / 2), X, -216],
    ['a worm', '219', '227', [19.05, 0, 9.525], turn(X, -Math.PI / 2), Y, 3],
  ])('%s turns a gear by its teeth', (_, first, second, position, rotation, axis, degrees) => {
    const parts = [lay(1, first, [0, 0, 0]), lay(2, second, position, rotation)]
    const motion = startMotion(parts, [], shapesOf(parts))
    const at = motion.spotIn(1, [0, 15, 0])
    const by = run(motion, 24, axis, (frame) => ({ id: 1, at, to: rotate(turn(Z, (frame * 3 * Math.PI) / 180), [0, 15, 0]) }))
    expect(by(2)).toBeCloseTo(degrees, 0)
  })

  const [CASE, LEFT, RIGHT] = [2, 3, 4]
  /** A differential between two plates, on a shaft from each side. */
  function differential(kind: string, shaft: string, near: number, far: number) {
    const middle: Vec3 = [0, 0, 28.575]
    const bevels = [NO_TURN, turn(X, Math.PI), turn(Y, Math.PI / 2)].map((rotation, i) => lay(5 + i, '463', middle, rotation))
    const stand = [lay(1, '059', [0, 0, 0]), lay(9, '059', [0, 0, 57.15]), lay(10, '070', [69.85, 69.85, 53.975]), lay(11, '070', [-69.85, 69.85, 53.975])]
    return [
      ...stand, lay(CASE, kind, [0, 0, 12.7], turn(Y, -Math.PI / 2)), lay(LEFT, shaft, [0, 0, near]), lay(RIGHT, shaft, [0, 0, far]),
      ...bevels, lay(8, '117', add(middle, [-12.7, 0, 0]), turn(Y, Math.PI / 2)),
    ]
  }

  test('a motor that is off holds its side of a differential, while the one on the other side runs', () => {
    const motors = [-1, 1].flatMap((way, i): PlacedPart[] => [
      { id: 20 + i, part: '228-2560', position: [9.525, 0, 28.575 + way * 31.876], rotation: turn(X, (way * -Math.PI) / 2) },
      ...[1, -1].map((side, k) => lay(22 + 2 * i + k, '060', [6.35 * side, 6.35 * side, 28.575 + way * 31.75])),
    ])
    const parts = [...differential('245', '119', 9.525, 47.625), ...motors]
    const motion = startMotion(parts, [], shapesOf(parts))
    expect(motion.motors).toEqual([20, 21])
    motion.switchMotor(20)
    const by = run(motion, 60, Z)
    expect([LEFT, CASE, RIGHT].map((id) => Math.abs(Math.round(by(id))))).toEqual([180, 90, 0])
  })

  test.each(['245', '347'])('differential %s shares the turn of its case between both sides', (kind) => {
    const parts = differential(kind, '120', 3.175, 53.975)
    /** Turns one of them by hand, a quarter of the way around. */
    function lead(id: number, height: number) {
      const motion = startMotion(parts, [], shapesOf(parts))
      const at = motion.spotIn(id, [0, 9, height])
      return run(motion, 18, Z, (frame) => ({ id, at, to: rotate(turn(Z, (frame * 5 * Math.PI) / 180), [0, 9, height]) }))
    }
    const byCase = lead(CASE, 12.7)
    expect([CASE, LEFT, RIGHT].map((id) => Math.round(byCase(id)))).toEqual([90, 90, 90])
    const bySide = lead(5, 19.05)
    expect(bySide(LEFT)).toBeCloseTo(90, 0)
    expect(bySide(RIGHT)).toBeLessThan(45)
    expect(bySide(LEFT) + bySide(RIGHT)).toBeCloseTo(2 * bySide(CASE), 0)
  })

  test('a short beam turns on one pin, which its weight could not do', () => {
    const parts = [lay(1, '046', [0, 0, 0]), lay(2, '060', [6.35, 6.35, 3.175]), lay(3, '003', [6.35, 6.35, 6.35])]
    expect(startMotion(parts, [], shapesOf(parts)).canMove(3)).toBe(true)
  })

  test.each([false, true])('what turns freely on an arm stops with it, while a motor runs: %s', (isRunning) => {
    const [ARM, LOOSE, DRIVEN] = [1, 2, 3]
    const motor: PlacedPart = { id: 4, part: '228-2560', position: [66.675, 53.65, -3.301], rotation: turn(X, Math.PI / 2) }
    const parts = [
      lay(ARM, '007', [0, 66.35, 6.35]), lay(LOOSE, '120', [-6.35, 66.35, 28.575]), lay(DRIVEN, '120', [57.15, 53.65, 15.875]), motor,
      lay(5, '046', [0, 60, 0]), lay(6, '060', [-44.45, 66.35, 3.175]), lay(7, '164', [-6.35, 66.35, 12.7]), lay(8, '060', [69.85, 53.65, -3.175]), lay(9, '060', [82.55, 53.65, -3.175]),
    ]
    const motion = startMotion(parts, [], shapesOf(parts))
    if (isRunning) motion.switchMotor(motor.id)
    // The arm is pulled down past its reach, and then held still there.
    const at: Vec3 = [-25.4, 66.35, 9.35]
    const hold = (frame: number) => ({ id: ARM, at, to: add(at, [60, -200, 0], Math.min(1, frame / 90)) })
    run(motion, 95, Z, hold)
    const by = run(motion, 60, Z, () => hold(90))
    expect([ARM, LOOSE, DRIVEN].map((id) => Math.abs(Math.round(by(id))))).toEqual([0, 0, isRunning ? 180 : 0])
    expect(motion.advance(1 / 60, hold(90))).toBe(isRunning)
  })

  test('racks that are pinned end to end slide on as one, with a gear right where they meet', () => {
    const racks = [0, 63.5].map((x, i) => lay(2 + i, '216', [x - 0.365, -5.46, -62.48]))
    const parts = [lay(1, '217', [0, 0, 0], turn(Y, Math.PI / 2)), ...racks, lay(4, '060', [31.9, 0, 0], turn(Y, Math.PI / 2)), lay(5, '213', [31.75, 12.7, 0])]
    const slide = (id: number, by: number) => {
      const motion = startMotion(parts, [], shapesOf(parts))
      const turned = run(motion, 30, Z, (frame) => ({ id, at: [0, 0, 0], to: [(frame / 30) * by, 0, 0] }))
      return [motion.parts().find((p) => p.id === id)!.position[0] - parts.find((p) => p.id === id)!.position[0], turned(5)]
    }
    expect(slide(1, 60)[0]).toBeCloseTo(60, 1)
    const [by, turned] = slide(2, 15)
    expect(by).toBeCloseTo(15, 1)
    expect(Math.abs(turned)).toBeCloseTo((15 / (63.5 / 19)) * 30, 0)
  })

  test('a rack slides through its bracket', () => {
    const parts = [lay(1, '1469', [0, 0, 0]), lay(2, '1472', [0, 0, 0]), lay(3, '213', [0, 9.525, 0])]
    const motion = startMotion(parts, [], shapesOf(parts))
    const by = run(motion, 20, Z, (frame) => ({ id: 2, at: [0, 0, 0], to: [frame, 0, 0] }))
    expect(motion.parts()[1].position[0]).toBeCloseTo(20, 1)
    expect(by(3)).toBeCloseTo((20 / (76.2 / 23)) * 30, 0)
  })
})
