import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { findBodies } from '../../src/core/bodies.ts'
import { startGravity } from '../../src/core/gravity.ts'
import { startMotion } from '../../src/core/motion.ts'
import type { Part } from '../../src/core/part.ts'
import { parseProject, type PlacedPart } from '../../src/core/project.ts'
import { inWorld, join } from '../../src/core/snap.ts'
import { add, compose, cross, distance, dot, NO_TURN, rotate, turn, type Quat, type Vec3 } from '../../src/core/vec.ts'
import { bigRobot } from '../big-robot.ts'

// The VEX files stay off git, so these checks only run where the parts have been converted.
const folder = 'vex-cad/parts'
const read = (file: string, from = 'e2e') => parseProject(readFileSync(`${from}/${file}.json`, 'utf8')).parts
const raised = (parts: PlacedPart[], by: number) => parts.map((p): PlacedPart => ({ ...p, position: [p.position[0], p.position[1] + by, p.position[2]] }))

const shapesOf = (parts: PlacedPart[]) =>
  new Map([...new Set(parts.map((p) => p.part))].map((id): [string, Part] => [id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))]))

/** Where the parts are once they lie still, or after `limit` seconds. */
async function letFall(parts: PlacedPart[], limit = 8) {
  const gravity = await startGravity(parts, shapesOf(parts))
  let isStill = false
  for (let frame = 0; frame < limit * 60 && !isStill; frame++) isStill = !gravity.advance(1 / 60)
  const byId = new Map(gravity.parts().map((p) => [p.id, p]))
  return { at: (id: number) => byId.get(id)!.position, turned: (id: number) => byId.get(id)!.rotation, areOne: gravity.areOne, isStill }
}

describe.skipIf(!existsSync(folder))('gravity', () => {
  const drivetrain = read('drivetrain')
  const CHASSIS = 1

  test.each([0, 150, -150])('a robot %i mm up ends on its wheels in one piece', async (up) => {
    const { at, areOne, isStill } = await letFall(raised(drivetrain, up))
    expect(isStill).toBe(true)
    const axles = drivetrain.filter((p) => !areOne(p.id, CHASSIS) && p.part === '228-2500-2238')
    expect(axles).toHaveLength(2) // the other two are in motors, which hold them
    for (const p of [...axles, ...drivetrain.filter((p) => areOne(p.id, CHASSIS))]) {
      expect(Math.abs(at(p.id)[1] - p.position[1])).toBeLessThan(1)
      expect(Math.abs(distance(at(p.id), at(CHASSIS)) - distance(p.position, drivetrain.find((q) => q.id === CHASSIS)!.position))).toBeLessThan(0.5)
    }
  })

  // Rapier rests rounded parts on slivers of a side, which made these shake forever.
  test.each(['228-2540', '228-2560', '228-2500-209', '228-2500-026'])('%s lies still however it lands', async (part) => {
    for (const rotation of [NO_TURN, turn([0, 0, 1], Math.PI / 2), turn([1, 0, 0], 0.4), turn([0.6, 0, 0.8], 2)])
      expect((await letFall([{ id: 1, part, position: [0, 150, 0], rotation }])).isStill).toBe(true)
  })

  test('a heavy robot that lands on its wheels stays on them', async () => {
    const { at, isStill } = await letFall(raised(bigRobot().parts, 60))
    expect(isStill).toBe(true)
    for (const p of bigRobot().parts) expect(distance(at(p.id), p.position)).toBeLessThan(15)
  })

  test('2,015 parts fall as one solid with two loose wheels, and hardly move', async () => {
    const { parts } = bigRobot()
    expect(findBodies(parts, shapesOf(parts)).bodies.map((b) => b.length).sort((a, b) => b - a)).toEqual([2007, 4, 4])
    const { at, isStill } = await letFall(parts, 3)
    expect(isStill).toBe(true)
    for (const p of parts) expect(distance(at(p.id), p.position)).toBeLessThan(5)
  })

  test.each([
    ['clawbot', 159, 53],
    ['clawbot-gen1', 210, 114],
  ])('%s: the motor of the arm holds up its claw by the gears, and without it the arm sinks', async (robot, CLAW, MOTOR) => {
    const parts = read(robot, 'src/demos')
    const sinks = async (parts: PlacedPart[]) => {
      const { at, isStill } = await letFall(parts, 3)
      expect(isStill).toBe(true)
      return parts.find((p) => p.id === CLAW)!.position[1] - at(CLAW)[1]
    }
    expect(Math.abs(await sinks(parts))).toBeLessThan(1)
    expect(await sinks(parts.filter((p) => p.id !== MOTOR))).toBeGreaterThan(10)
  })

  // Falling parts are faster than a thin plate is thick for each step.
  test.each([15, 60, 300, 1000])('a beam that falls %i mm lands on the plate below it', async (up) => {
    const flat = turn([1, 0, 0], Math.PI / 2)
    const [PLATE, BEAM] = ['228-2500-059', '228-2500-026']
    const { at } = await letFall([{ id: 1, part: PLATE, position: [0, 3.175, 0], rotation: flat }, { id: 2, part: BEAM, position: [0, 9.525 + up, 0], rotation: flat }])
    expect(Math.abs(at(2)[1] - 9.525)).toBeLessThan(1)
  })

  test('a pin holds a beam unless its weight can turn it', () => {
    const [BEAM, PIN] = ['228-2500-026', '228-2500-060']
    const library = shapesOf([BEAM, PIN].map((part) => ({ id: 0, part, position: [0, 0, 0], rotation: NO_TURN })))
    const plain = { view: [0, 0, -1] as Vec3, flip: false, spin: 0 }
    /** Two beams, end to end on one pin. */
    const pair = (rotation: Quat) => {
      const first: PlacedPart = { id: 1, part: BEAM, position: [0, 200, 0], rotation }
      const holes = library.get(BEAM)!.connectors.filter((c) => c.kind === 'hole').sort((a, b) => a.at[0] - b.at[0])
      const end = inWorld(holes.at(-1)!, first)
      const pose = { position: [0, 0, 0] as Vec3, rotation: NO_TURN }
      const pin: PlacedPart = { id: 2, part: PIN, ...join(library.get(PIN)!.connectors[0], pose, end, plain) }
      const free = library.get(PIN)!.connectors.map((c) => inWorld(c, pin)).find((c) => distance(c.at, end.at) > 1)!
      const second: PlacedPart = { id: 3, part: BEAM, ...join(holes[0], { position: [0, 0, 0], rotation }, free, plain) }
      return findBodies([first, pin, second], library)
    }
    expect(pair(NO_TURN).hinges.map((h) => h.kind)).toEqual(['pin'])
    expect(pair(turn([1, 0, 0], Math.PI / 2)).bodies).toHaveLength(1)
  })

  test('a triangle on single pins is one solid, and a square can still fold', () => {
    const lay = (part: string, position: Vec3, degrees = 0) => ({ part, position, rotation: turn([0, 0, 1], (degrees * Math.PI) / 180) })
    const [SHORT, MIDDLE, LONG, PIN, LONG_PIN] = ['228-2500-006', '228-2500-008', '228-2500-010', '228-2500-060', '228-2500-061']
    const triangle = [
      lay(SHORT, [38.1, 0, 0]), lay(MIDDLE, [0, 50.8, 6.35], 90), lay(LONG, [38.1, 50.8, 12.7], 126.8699),
      lay(PIN, [0, 0, 3.175]), lay(PIN, [0, 101.6, 9.525]), lay(LONG_PIN, [76.2, 0, 9.525]),
    ]
    const square = [
      lay(SHORT, [0, -38.1, 0]), lay(SHORT, [0, 38.1, 0]), lay(SHORT, [-38.1, 0, 6.35], 90), lay(SHORT, [38.1, 0, 6.35], 90),
      ...[-38.1, 38.1].flatMap((x) => [-38.1, 38.1].map((y) => lay(PIN, [x, y, 3.175]))),
    ]
    const sorted = (shape: ReturnType<typeof lay>[]) => {
      const parts = shape.map((p, i): PlacedPart => ({ ...p, id: i + 1 }))
      const { bodies, hinges } = findBodies(parts, shapesOf(parts))
      return [bodies.length, hinges.length]
    }
    expect([sorted(triangle), sorted(square)]).toEqual([[1, 0], [4, 4]])
  })

  test('the battery stays in the brain', () => {
    const parts = ['228-2540', '228-2604'].map((part, i): PlacedPart => ({ id: i + 1, part, position: [0, 50, 0], rotation: NO_TURN }))
    expect(findBodies(parts, shapesOf(parts)).bodies).toHaveLength(1)
  })

  test('a cable between loose parts falls with them and stays plugged in', async () => {
    const parts: PlacedPart[] = [
      { id: 1, part: '228-2540', position: [0, 250, 0], rotation: NO_TURN },
      { id: 2, part: '228-2560', position: [150, 200, 60], rotation: NO_TURN },
    ]
    const path: Vec3[] = [[40, 260, 30], [80, 280, 80], [130, 170, 60]]
    const long = (way: Vec3[]) => way.slice(1).reduce((sum, p, i) => sum + distance(p, way[i]), 0)
    const gravity = await startGravity(parts, shapesOf(parts), [{ ends: [1, 2], path }, { ends: [1, 1], path }])
    for (let frame = 0; frame < 480 && gravity.advance(1 / 60); frame++);
    const [loose, carried] = gravity.paths()
    expect(carried).toBeNull()
    expect(long(loose!)).toBeLessThan(long(path) * 1.05)
    expect(Math.min(...loose!.map((p) => p[1]))).toBeGreaterThan(-5)
    const ends = gravity.parts().map((p, i) => distance(i ? loose!.at(-1)! : loose![0], p.position) - distance(i ? path[2] : path[0], parts[i].position))
    for (const drift of ends) expect(Math.abs(drift)).toBeLessThan(0.5)
  })

  // Two plates stand up with a shaft and a sprocket at each end between them, and chain around both. The links come last.
  const drive = read('chain-drive')
  const [SHAFT, SPROCKET] = [4, 6]
  /** Links halfway along the top, then along the bottom. */
  const middle = [1, -1].map((side) => drive.filter((p) => p.id >= 100 && Math.abs(p.position[0]) < 4 && Math.sign(p.position[1] - 31.75) === side).map((p) => p.id))
  const sag = (at: Awaited<ReturnType<typeof letFall>>['at']) => middle.map(([id]) => drive.find((p) => p.id === id)!.position[1] - at(id)[1])

  test('chain that fits stays on and hardly sags', async () => {
    const { at, areOne } = await letFall(drive)
    expect(areOne(SHAFT, SPROCKET)).toBe(true)
    for (const down of sag(at)) expect(Math.abs(down)).toBeLessThan(3)
    for (const p of drive) expect(distance(at(p.id), p.position)).toBeLessThan(4)
  })

  test('chain that Motion left between two teeth stays on too', async () => {
    const motion = startMotion(drive, [], shapesOf(drive))
    const [WHEEL, middle] = [5, drive.find((p) => p.id === 5)!.position]
    const top: Vec3 = [0, 12, 0]
    motion.advance(1 / 60, { id: WHEEL, at: motion.spotIn(WHEEL, add(middle, top)), to: add(middle, rotate(turn([0, 0, 1], -Math.PI / 16), top)) })
    const left = motion.parts()
    const { at } = await letFall(left)
    for (const p of left) expect(distance(at(p.id), p.position)).toBeLessThan(4)
  })

  test('chain that is too long sags', async () => {
    const closer = drive.map((p): PlacedPart => (p.id === SHAFT || p.id === SPROCKET ? { ...p, position: [p.position[0] - 12.7, p.position[1], p.position[2]] } : p))
    const { at } = await letFall(closer)
    expect(Math.max(...sag(at))).toBeGreaterThan(6)
  })

  test('chain whose ends pass each other is closed, and chain with a gap is not', () => {
    const shifted = (by: number) => drive.map((p): PlacedPart => (p.position[0] > 70 ? { ...p, position: [p.position[0] + by, p.position[1], p.position[2]] } : p))
    const links = (by: number) => findBodies(shifted(by), shapesOf(drive)).loops.size
    expect([links(-3), links(0), links(3)]).toEqual([64, 64, 0])
  })

  const [LINK, TREAD, UP] = ['228-2500-230', '228-2500-231', 6.35]
  // Plain chain, tread, and a mix. Backwards is towards the pads, which face out. The limit is for the first kind of link, whose pad is over the hinge.
  test.each([
    [[LINK], 96],
    [[TREAD], 1],
    [[TREAD, LINK], 27],
  ])('a loop of %j that falls over a shaft neither passes through itself nor bends too far', async (row, backwards) => {
    const chain: Omit<PlacedPart, 'id'>[] = []
    let end: Vec3 = [-31.75, 27.6, 57.15]
    for (const [side, count] of [13, 5, 13, 5].entries())
      for (let i = 0; i < count; i++) {
        const way = turn([1, 0, 0], (-side * Math.PI) / 2)
        end = add(end, rotate(way, [0, 0, UP]))
        chain.push({ part: row[chain.length % row.length], position: end, rotation: compose(way, turn([0, 0, 1], Math.PI)) })
      }
    // A plate on the floor holds the shaft, and a sprocket on its other side keeps it from falling over.
    const stand = ['228-2500-235', '228-2500-2236', '228-2500-043'].map((part, i) => ({ part, position: (i < 2 ? [-57.15, 44.3, 76.2] : [-50.8, 25.25, 120.65]) as Vec3, rotation: turn([0, 1, 0], -Math.PI / 2) }))
    const { at, turned, isStill } = await letFall([...chain, ...stand].map((p, i) => ({ ...p, id: i + 1 })))
    expect(isStill).toBe(true)

    const links = chain.map((_, i) => ({ to: at(i + 1), way: rotate(turned(i + 1), [0, 0, UP]), out: rotate(turned(i + 1), [0, 1, 0]) }))
    const next = (i: number) => links[(i + 1) % links.length]
    const bends = links.map(({ way, out }, i) => (Math.atan2(dot(next(i).way, out), dot(next(i).way, way) / UP) * 180) / Math.PI)
    expect(Math.max(...bends.map(Math.abs))).toBeLessThan(96 + 2)
    expect(Math.max(...bends.filter((_, i) => i % row.length === 0))).toBeLessThan(backwards + 2)
    /** Which side of a link a point is on, seen along the shaft. */
    const sideOf = ({ to, way }: (typeof links)[0], p: Vec3) => Math.sign(cross(way, add(p, to, -1))[0])
    const isSplit = (one: (typeof links)[0], two: (typeof links)[0]) => sideOf(one, two.to) !== sideOf(one, add(two.to, two.way, -1))
    const crossed = links.flatMap((one, i) => links.slice(i + 2).filter((two) => next(links.indexOf(two)) !== one && isSplit(one, two) && isSplit(two, one)))
    expect(crossed).toEqual([])
  })

  test('gears that mesh do not push each other away', async () => {
    const gears = ['228-2500-214', '228-2500-213'].map((part, i): PlacedPart => ({ id: i + 1, part, position: [i * 25.4, 30, 0], rotation: NO_TURN }))
    const { at } = await letFall(gears, 0.05)
    expect(distance(at(1), at(2))).toBeCloseTo(25.4, 0)
  })

  test('nothing to drop is fine', async () => {
    expect((await letFall([])).isStill).toBe(true)
  })
})
