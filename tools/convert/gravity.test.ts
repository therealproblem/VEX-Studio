import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { spanAlong } from '../../src/core/blocking.ts'
import { findBodies } from '../../src/core/bodies.ts'
import { startGravity } from '../../src/core/gravity.ts'
import { startMotion } from '../../src/core/motion.ts'
import type { Part } from '../../src/core/part.ts'
import { parseProject, type PlacedPart } from '../../src/core/project.ts'
import { stretchTires } from '../../src/core/stretch.ts'
import { add, compose, cross, distance, dot, inverse, least, NO_TURN, rotate, turn, type Vec3 } from '../../src/core/vec.ts'
import { bigRobot } from '../big-robot.ts'

// The VEX files stay off git, so these checks only run where the parts have been converted.
const folder = 'vex-cad/parts'
const read = (file: string, from = 'e2e') => parseProject(readFileSync(`${from}/${file}.json`, 'utf8')).parts
const raised = (parts: PlacedPart[], by: number) => parts.map((p): PlacedPart => ({ ...p, position: [p.position[0], p.position[1] + by, p.position[2]] }))

const shapesOf = (parts: PlacedPart[]) =>
  new Map([...new Set(parts.map((p) => p.part))].map((id): [string, Part] => [id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))]))

/** Where the parts are once they lie still, or after `limit` seconds. */
async function letFall(parts: PlacedPart[], limit = 8, now = parts, library = shapesOf(parts)) {
  const gravity = await startGravity(parts, [], library, now)
  let isStill = false
  for (let frame = 0; frame < limit * 60 && !isStill; frame++) isStill = !gravity.advance(1 / 60)
  const byId = new Map(gravity.parts().map((p) => [p.id, p]))
  const areOne = (a: number, b: number) => gravity.bodyOf.get(a) === gravity.bodyOf.get(b)
  return { at: (id: number) => byId.get(id)!.position, turned: (id: number) => byId.get(id)!.rotation, areOne, isStill }
}

describe.skipIf(!existsSync(folder))('gravity', () => {
  const drivetrain = read('drivetrain')
  const CHASSIS = 1

  test.each([0, 150, -150])('a robot %i mm up ends on its wheels in one piece', async (up) => {
    const { at, areOne, isStill } = await letFall(raised(drivetrain, up))
    expect(isStill).toBe(true)
    const axles = drivetrain.filter((p) => !areOne(p.id, CHASSIS) && p.part === '228-2500-2238')
    expect(axles).toHaveLength(4)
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

  test('2,019 parts fall as one solid on four wheels, and hardly move', async () => {
    const { parts } = bigRobot()
    expect(findBodies(parts, shapesOf(parts)).bodies.map((b) => b.length).sort((a, b) => b - a)).toEqual([2003, 4, 4, 4, 4])
    const { at, isStill } = await letFall(parts, 3)
    expect(isStill).toBe(true)
    for (const p of parts) expect(distance(at(p.id), p.position)).toBeLessThan(5)
  })

  test('the motor of an arm holds up its claw by the gears, and without it the arm sinks', async () => {
    const [CLAW, MOTOR] = [159, 53]
    const parts = read('clawbot', 'src/demos')
    const sinks = async (parts: PlacedPart[]) => {
      const { at, isStill } = await letFall(parts, 3)
      expect(isStill).toBe(true)
      return parts.find((p) => p.id === CLAW)!.position[1] - at(CLAW)[1]
    }
    expect(Math.abs(await sinks(parts))).toBeLessThan(1)
    expect(await sinks(parts.filter((p) => p.id !== MOTOR))).toBeGreaterThan(10)
  })

  /** A plate that lies on the floor, and a beam that lies flat with its middle this high. On the plate it is at 9.525, a hair above it. */
  const stack = (high: number): PlacedPart[] => [['228-2500-059', 3.175], ['228-2500-026', high]].map(([part, y], i) => ({ id: i + 1, part, position: [0, y, 0], rotation: turn([1, 0, 0], Math.PI / 2) }) as PlacedPart)

  // Falling parts are faster than a thin plate is thick for each step.
  test.each([15, 60, 300, 1000])('a beam that falls %i mm lands on the plate below it', async (up) => {
    const { at } = await letFall(stack(9.525 + up))
    expect(Math.abs(at(2)[1] - 9.525)).toBeLessThan(1)
  })

  // Parts that touch are a hair inside each other in the CAD. Only what is in deeper is built into the other, and never touches it.
  test('a beam that lies a hair deep in a plate stays on it, and one that is built into it falls through', async () => {
    const lands = async (deep: number) => (await letFall(stack(9.275 - deep))).at(2)[1]
    expect(await lands(0.15)).toBeGreaterThan(8)
    expect(await lands(1)).toBeLessThan(4)
  })

  const lay = (id: number, part: string, position: Vec3, rotation = NO_TURN): PlacedPart => ({ id, part: part.length > 4 ? part : `228-2500-${part}`, position, rotation })
  const [UPRIGHT, FORWARD] = [turn([0, 0, 1], Math.PI / 2), turn([1, 0, 0], -Math.PI / 2)]
  /** Two plates that stand up, held apart by standoffs. All else is on the front one, with its holes at y = 76.1 plus or minus 6.35, 19.05 and so on. */
  const stand = [
    ...[0, -57.15].map((z, i) => lay(1 + i, '059', [0, 76.1, z])),
    ...[-57.15, 57.15].flatMap((x) => [18.95, 133.25].map((y): Vec3 => [x, y, -3.175])).map((at, i) => lay(3 + i, '070', at)),
  ]

  test('a pin holds a beam unless its weight can turn it', async () => {
    /** How far the middle of a beam sinks that is on one pin at its end. */
    const sinks = async (beam: string, reach: number) => {
      const parts = [...stand, lay(7, '060', [6.35, 133.25, 3.175]), lay(8, beam, [6.35 + reach, 133.25, 6.35])]
      const { at, areOne } = await letFall(parts, 3)
      expect([areOne(1, 7), areOne(1, 8)]).toEqual([true, false])
      return 133.25 - at(8)[1]
    }
    expect(await sinks('006', 38.1)).toBeLessThan(0.3)
    expect(await sinks('014', 95.25)).toBeGreaterThan(50)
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

  test('a motor that is only plugged in hangs on its cable, and a slack one pulls at nothing', async () => {
    const [CLAW, MOTOR] = [159, 900]
    const { parts, cables = [] } = parseProject(readFileSync('src/demos/clawbot.json', 'utf8'))
    const claw = parts.find((p) => p.id === CLAW)!.position
    const robot: PlacedPart[] = [...parts, { id: MOTOR, part: '228-2560', position: add(claw, [0, -150, 60]), rotation: NO_TURN }]
    for (const long of [170, 600]) {
      const gravity = await startGravity(robot, cables, shapesOf(robot), robot, [{ between: [CLAW, MOTOR], at: [claw, robot.at(-1)!.position], long }])
      for (let frame = 0; frame < 600; frame++) gravity.advance(1 / 60)
      const [held, hung] = [CLAW, MOTOR].map((id) => gravity.parts().find((p) => p.id === id)!.position)
      expect(distance(held, claw)).toBeLessThan(long === 170 ? 5 : 0.5) // its own motor gives a little under the weight
      if (long === 170) expect(Math.abs(distance(held, hung) - long)).toBeLessThan(1)
      else expect(hung[1]).toBeLessThan(60)
    }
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

  test('a hand can hold a sprocket, but not the chain that goes around with it', async () => {
    const gravity = await startGravity(drive, [], shapesOf(drive))
    expect(gravity.spotIn(SPROCKET, [0, 0, 0])).toBeDefined()
    expect(gravity.spotIn(100, [0, 0, 0])).toBeUndefined()
  })

  test('chain that Motion left between two teeth stays on too', async () => {
    const motion = startMotion(drive, [], shapesOf(drive))
    const [WHEEL, middle] = [5, drive.find((p) => p.id === 5)!.position]
    const top: Vec3 = [0, 12, 0]
    motion.advance(1 / 60, { id: WHEEL, at: motion.spotIn(WHEEL, add(middle, top)), to: add(middle, rotate(turn([0, 0, 1], -Math.PI / 16), top)) })
    const left = motion.parts()
    const { at } = await letFall(drive, 8, left)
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

  const [RACK, BRACKET, MOTOR] = [7, 8, 12]
  /** A rack that stands up in its bracket. In front of that is a motor with a pinion for it. */
  const rail = [lay(BRACKET, '1469', [-3.175, 114.2, 9.525], UPRIGHT), lay(RACK, '1472', [-3.175, 114.2, 9.525], UPRIGHT), ...[9, 10].map((id, i) => lay(id, '060', [6.35, 107.85 + 12.7 * i, 3.175]))]
  const driven = [...rail, lay(11, '213', [-12.7, 114.2, 12.575]), lay(MOTOR, '228-2560', [-3.175, 114.2, 15.875], FORWARD), lay(13, '078', [-12.7, 114.2, 6.225]), ...[14, 15].map((id, i) => lay(id, '060', [6.35, 107.85 + 12.7 * i, 15.875]))]

  test('a rack slides down to where its bracket ends', async () => {
    const { at, isStill } = await letFall([...stand, ...rail])
    expect(isStill).toBe(true)
    const [x, y, z] = add(at(RACK), at(BRACKET), -1)
    expect(y).toBeCloseTo(-23.2, 0)
    expect(Math.hypot(x, z)).toBeLessThan(0.1)
  })

  test('a motor holds a rack up by its pinion, takes it to its end, and says that it is stuck there', async () => {
    const parts = [...stand, ...driven]
    const gravity = await startGravity(parts, [], shapesOf(parts))
    /** How high the rack is above the middle of its bracket after a second more. */
    const wait = () => {
      for (let i = 0; i < 60; i++) gravity.advance(1 / 60)
      const [rack, bracket] = [RACK, BRACKET].map((id) => gravity.parts().find((p) => p.id === id)!.position)
      return rack[1] - bracket[1]
    }
    expect(wait()).toBeCloseTo(0, 1)
    expect(gravity.motors).toEqual([MOTOR])
    gravity.switchMotor(MOTOR)
    // Half a turn a second, with 12 teeth on racks that have 23 on 76.2 mm.
    const one = wait()
    expect(Math.abs(one)).toBeCloseTo((6 * 76.2) / 23, 0)
    expect(gravity.isStalled()).toBe(false)
    expect(wait() / Math.sign(one)).toBeCloseTo(23.1, 0)
    expect(gravity.isStalled()).toBe(true)
    gravity.switchMotor(MOTOR)
    expect(wait() / Math.sign(one)).toBeCloseTo(23.1 - 19.9, 0)
    expect(gravity.isStalled()).toBe(false)
  })

  test('a robot drives as far as its wheels roll', async () => {
    const gravity = await startGravity(drivetrain, [], shapesOf(drivetrain))
    const [left, right] = gravity.motors
    const from = gravity.middle()
    for (const id of [left, right, right]) gravity.switchMotor(id) // so that both sides go the same way
    for (let i = 0; i < 120; i++) gravity.advance(1 / 60)
    const [x, up, z] = add(gravity.parts()[0].position, drivetrain[0].position, -1)
    // One turn of a wheel in two seconds.
    expect(Math.hypot(x, z) / 200).toBeCloseTo(1, 1)
    expect(Math.abs(up)).toBeLessThan(1)
    // Its middle, which the camera goes along with, has gone as far. It turns a little on the way, so not quite the same.
    expect(distance(add(gravity.middle(), from, -1), [x, up, z])).toBeLessThan(3)
  })

  // One has a belt around two hubs on each side, the other links around two sprockets.
  test.each(['belts', 'links'])('a tank stands on its treads, goes as fast as they do, and turns when they go opposite ways: %s', async (kind) => {
    const [reach, low, wheel, radius] = kind === 'belts' ? [38.1, 12.6, '1950', 16.1] : [44.45, 18.95, '233', 16.27]
    /** Fourteen links to the left along the top, eight around the sprocket, and the same back again. */
    const links = (first: number, z: number) => {
      let at: Vec3 = [reach, low + radius, z]
      return Array.from({ length: 44 }, (_, i) => {
        const way = turn([0, 0, 1], Math.PI * (Math.floor(i / 22) + 1 + (i % 22 < 14 ? 0 : (2 * (i % 22) - 27) / 16)))
        at = add(at, rotate(way, [UP, 0, 0]))
        return lay(first + i, TREAD, at, compose(way, turn([Math.SQRT1_2, 0, Math.SQRT1_2], Math.PI)))
      })
    }
    const tank = [1, -1].flatMap((side) => {
      const [first, z] = side > 0 ? [100, 0] : [200, -57.15]
      return [
        lay(first, '228-2560', [9.525 - side * reach, low, z - side * 3.301], turn([1, 0, 0], (side * Math.PI) / 2)),
        ...[-6.35, 6.35].map((by, i) => lay(first + 1 + i, '060', [by - side * reach, low + by, z - side * 3.175])),
        ...[-reach, reach].flatMap((x, i) => [lay(first + 3 + i, '120', [x, low, z + side * 15.875]), lay(first + 5 + i, wheel, [x, low, z + side * 19.05], turn([1, 0, 0], side > 0 ? Math.PI : 0))]),
        ...(kind === 'belts' ? [lay(first + 10, '228-2500-1960-1950', [0, low, z + side * 28.575])] : links(first + 10, z + side * 19.05)),
      ]
    })
    const parts = [...stand, ...tank]
    const library = shapesOf(parts)
    const gravity = await startGravity(parts, [], library)
    const lowest = (of: (id: number) => boolean) => Math.min(...gravity.parts().filter((p) => of(p.id)).map((p) => spanAlong(p, library.get(p.part)!, [0, 1, 0])[0]))
    /** How far it goes in two seconds, and which way it then faces, in radians. */
    const drive = () => {
      const from = gravity.parts()[0]
      for (let i = 0; i < 120; i++) gravity.advance(1 / 60)
      const to = gravity.parts()[0]
      return [distance(from.position, to.position), Math.abs(dot(rotate(from.rotation, [0, 0, 1]), rotate(to.rotation, [1, 0, 0])))]
    }
    drive()
    expect(Math.abs(lowest((id) => id % 100 >= 10))).toBeLessThan(1.5)
    expect(lowest((id) => id % 100 < 10)).toBeGreaterThan(1.5)

    const [front, back] = gravity.motors
    for (const id of [front, back, back]) gravity.switchMotor(id)
    const [far, turned] = drive()
    expect(far / (2 * Math.PI * radius)).toBeCloseTo(1, 1)
    expect(turned).toBeLessThan(0.05)
    gravity.switchMotor(front)
    expect(drive()[1]).toBeGreaterThan(0.7)
  })

  test('an arm goes on from where Motion left it, with its motor on, and stays where that stops', async () => {
    const [CLAW, SHOULDER] = [210, 114]
    const parts = read('clawbot-gen1', 'src/demos')
    const heightIn = (parts: PlacedPart[]) => parts.find((p) => p.id === CLAW)!.position[1]
    const motion = startMotion(parts, [], shapesOf(parts))
    motion.switchMotor(SHOULDER)
    for (let i = 0; i < 60; i++) motion.advance(1 / 60, null)
    const left = motion.parts()
    const up = heightIn(left) - heightIn(parts)
    expect(Math.abs(up)).toBeGreaterThan(20)

    const gravity = await startGravity(parts, [], shapesOf(parts), left)
    expect(heightIn(gravity.parts()) - heightIn(left)).toBeCloseTo(0, 1)
    for (const id of motion.clicks()) gravity.switchMotor(id)
    for (let i = 0; i < 30; i++) gravity.advance(1 / 60)
    const now = heightIn(gravity.parts())
    expect((now - heightIn(left)) / up).toBeGreaterThan(0.3)
    for (const id of [SHOULDER, SHOULDER]) gravity.switchMotor(id) // the other way around, then off
    for (let i = 0; i < 120; i++) gravity.advance(1 / 60)
    expect(Math.abs(heightIn(gravity.parts()) - now)).toBeLessThan(2)
  })

  test('gravity does not throw a robot about as it starts from where Motion left it', async () => {
    const parts = read('clawbot', 'src/demos')
    const left = startMotion(parts, [], shapesOf(parts)).parts() // with its gears turned a little, so that they mesh
    const gravity = await startGravity(parts, [], shapesOf(parts), left)
    gravity.advance(1 / 120)
    const now = new Map(gravity.parts().map((p) => [p.id, p.position]))
    expect(Math.max(...left.map((p) => distance(p.position, now.get(p.id)!)))).toBeLessThan(0.5) // it only starts to sink onto its tires
  })

  /** Lets time pass, with a hand that takes a spot of a part this far from where it is, within a second. */
  function pullBy(gravity: Awaited<ReturnType<typeof startGravity>>, id: number, from: Vec3, by: Vec3, seconds: number) {
    const at = gravity.spotIn(id, from)!
    for (let i = 1; i <= seconds * 60; i++) gravity.advance(1 / 60, { id, at, to: add(from, by, Math.min(1, i / 60)) })
  }
  const wait = (gravity: Awaited<ReturnType<typeof startGravity>>, seconds: number) => {
    for (let i = 0; i < seconds * 60; i++) gravity.advance(1 / 60)
    return gravity.parts()
  }

  // A wheel fills most of the box around it, but the box inside it would let a beam in a third of the way to its middle.
  test('a beam that is pushed against the rim of a wheel stops there', async () => {
    const parts: PlacedPart[] = [{ id: 1, part: '228-2536', position: [0, 13.4, 0], rotation: NO_TURN }, { id: 2, part: '228-2500-014', position: [0, 3.175, 60], rotation: turn([1, 0, 0], Math.PI / 2) }]
    const gravity = await startGravity(parts, [], shapesOf(parts))
    const [wheel, beam] = wait(gravity, 1).map((p) => p.position)
    expect(beam[2] - wheel[2]).toBeCloseTo(60, 0)
    pullBy(gravity, 2, beam, [0, 0, -40], 2)
    const [pushed, at] = gravity.parts().map((p) => p.position)
    // The rim is 31.8 from the middle, and half of the beam's box is another 4.1.
    expect(Math.abs(at[2] - pushed[2] - 35.9)).toBeLessThan(1.5)
  })

  // Its arm is geared down so far that no hand moves it unless the motor gives way, and two of its wheels are geared together.
  test('a hand lifts an arm against its motor and turns a wheel on the spot, and both stay as they are left', async () => {
    const [BRAIN, CLAW, WHEEL] = [96, 253, 10]
    const parts = read('clawbot-gen1', 'src/demos')
    const gravity = await startGravity(parts, [], shapesOf(parts))
    const find = (now: PlacedPart[], id: number) => now.find((p) => p.id === id)!
    const start = wait(gravity, 1.5)
    const risen = (now: PlacedPart[]) => find(now, CLAW).position[1] - find(start, CLAW).position[1]

    pullBy(gravity, CLAW, find(start, CLAW).position, [0, 60, 0], 1.5)
    const up = risen(gravity.parts())
    expect(up).toBeGreaterThan(30)
    const lifted = wait(gravity, 2)
    expect(Math.abs(risen(lifted) - up)).toBeLessThan(2)

    // The rim of the wheel, pushed along at its top.
    pullBy(gravity, WHEEL, add(find(lifted, WHEEL).position, [0, 28, 0]), [50, 0, 0], 1.5)
    const turned = wait(gravity, 2)
    expect(Math.acos(dot(rotate(find(turned, WHEEL).rotation, [1, 0, 0]), rotate(find(lifted, WHEEL).rotation, [1, 0, 0])))).toBeGreaterThan(0.7)
    expect(Math.abs(risen(turned) - up)).toBeLessThan(2)
    expect(distance(find(turned, BRAIN).position, find(start, BRAIN).position)).toBeLessThan(1)
    expect(gravity.advance(1 / 60)).toBe(false)
  })

  // What shares a hinge went through each other, so an arm went on through its own robot. The real shapes of these parts meet
  // at 72.5 degrees one way, a beam of the arm on one of the chassis, and at 15 the other, a standoff on a corner connector.
  test('an arm stops where it meets its own robot, both ways', async () => {
    const [BRAIN, ARM, MOTOR] = [134, 63, 53]
    const parts = read('clawbot', 'src/demos')
    const gravity = await startGravity(parts, [], shapesOf(parts))
    /** Which way the beam of the arm lies, as the brain sees it. */
    const lies = (now: PlacedPart[]) => rotate(inverse(now.find((p) => p.id === BRAIN)!.rotation), rotate(now.find((p) => p.id === ARM)!.rotation, [1, 0, 0]))
    const start = lies(wait(gravity, 1.5))
    /** By how many degrees the arm has turned, after waiting. */
    const turned = (seconds: number) => (Math.acos(dot(lies(wait(gravity, seconds)), start)) * 180) / Math.PI
    for (const real of [72.5, 15]) {
      gravity.switchMotor(MOTOR)
      expect(Math.abs(turned(4) - real)).toBeLessThan(4)
      expect(gravity.isStalled()).toBe(true)
      // Against its stop a motor pushes steadily. It hammered on it, and the arm trembled by most of a degree.
      const after = [1, 2, 3, 4, 5, 6].map(() => turned(0.05))
      expect(Math.max(...after) - Math.min(...after)).toBeLessThan(0.1)
    }
  })

  // Bent parts counted as filled in, so a finger of this claw was stopped by a corner connector that it really turns beside:
  // after 17 degrees of closing and 4 of opening. The real shapes meet at 30.25 degrees, the two fingers on each other, and at
  // 20.75 the other way, the fingers on standoffs of the claw's base.
  test('a claw closes until its fingers meet, and opens until its base stops them', async () => {
    const [BASE, FINGER, MOTOR] = [79, 173, 159]
    const parts = read('clawbot', 'src/demos')
    const gravity = await startGravity(parts, [], shapesOf(parts))
    /** How the finger is turned, as the base of the claw sees it. */
    const lies = (now: PlacedPart[]) => compose(inverse(now.find((p) => p.id === BASE)!.rotation), now.find((p) => p.id === FINGER)!.rotation)
    const start = lies(wait(gravity, 1.5))
    for (const real of [30.25, 20.75]) {
      gravity.switchMotor(MOTOR)
      const [x, y, z, w] = compose(lies(wait(gravity, 3)), inverse(start))
      const turned = (2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w)) * 180) / Math.PI
      expect(gravity.isStalled()).toBe(true)
      expect(Math.abs(turned - real)).toBeLessThan(3)
    }
  })

  // Each finger of this claw has a small tire stretched around its tip, to grip with. It was drawn round, through the beams. And only
  // a wheel fastens a tire, so the two were loose parts, and fell through the beams that they are built around.
  test('a tire that is stretched around a finger of a claw takes the shape of its tip and stays on it', async () => {
    const [TIRE, BEAM, ON_WHEEL] = [271, 261, 26]
    const built = read('clawbot-gen1', 'src/demos')
    const library = shapesOf(built)
    const parts = stretchTires(built, library)
    const find = (id: number) => parts.find((p) => p.id === id)!
    // The tip is 25.1 mm by 12.4 mm, and the rubber around it is 5.9 mm thick and 6.3 mm wide.
    const { box } = library.get(find(TIRE).part)!
    expect(add(box[1], box[0], -1).map(Math.round)).toEqual([37, 24, 6])
    expect(find(ON_WHEEL)).toBe(built.find((p) => p.id === ON_WHEEL))

    const { at, areOne } = await letFall(parts, 2, parts, library)
    expect(areOne(TIRE, BEAM)).toBe(true)
    expect(distance(at(TIRE), find(TIRE).position)).toBeLessThan(2)
  })

  // This arm is built resting on a pin of its tower. It went through that pin, down to the floor.
  test('without its motor a lifted arm sinks onto the pin that it is built on, and no further', async () => {
    const [CLAW, SHOULDER] = [210, 114]
    const all = read('clawbot-gen1', 'src/demos')
    const motion = startMotion(all, [], shapesOf(all))
    motion.switchMotor(SHOULDER)
    for (let i = 0; i < 60; i++) motion.advance(1 / 60, null)
    const [parts, lifted] = [all, motion.parts()].map((list) => list.filter((p) => p.id !== SHOULDER))
    const heightIn = (list: PlacedPart[]) => list.find((p) => p.id === CLAW)!.position[1]
    expect(heightIn(lifted) - heightIn(parts)).toBeGreaterThan(20)
    const { at, isStill } = await letFall(parts, 5, lifted)
    expect(isStill).toBe(true)
    expect(Math.abs(at(CLAW)[1] - heightIn(parts))).toBeLessThan(2)
  })

  // A hand that only held one spot let it swing around, and it came down on its side.
  test('a robot that is carried by its brain stays upright, and stands on its wheels again once it is let go', async () => {
    const BRAIN = 134
    const parts = read('clawbot', 'src/demos')
    const gravity = await startGravity(parts, [], shapesOf(parts))
    const brain = (now: PlacedPart[]) => now.find((p) => p.id === BRAIN)!
    const start = wait(gravity, 1.5)
    const leans = (now: PlacedPart[]) => Math.acos(Math.min(1, dot(rotate(brain(now).rotation, [0, 1, 0]), rotate(brain(start).rotation, [0, 1, 0]))))
    const gone = (now: PlacedPart[]) => add(brain(now).position, brain(start).position, -1)

    pullBy(gravity, BRAIN, brain(start).position, [0, 100, 200], 2)
    const carried = gravity.parts()
    expect(distance(gone(carried), [0, 100, 200])).toBeLessThan(5)
    expect(leans(carried)).toBeLessThan(0.05)
    const down = wait(gravity, 3)
    expect(Math.abs(gone(down)[1])).toBeLessThan(1)
    expect(distance(gone(down), [0, 0, 200])).toBeLessThan(10)
    expect(leans(down)).toBeLessThan(0.02)
    expect(gravity.advance(1 / 60)).toBe(false)
  })

  // What only lies in its claw falls out. Motion took it along with the claw as it is built, which put it back into it.
  test('Motion goes on from where weight left a robot, with its motor on, and leaves what fell out of it on the floor', async () => {
    const [BRAIN, CLAW, SHOULDER, TIRE, LOOSE] = [96, 253, 114, 271, 900]
    const built = read('clawbot-gen1', 'src/demos')
    // A small beam in the tip of a finger, where its tire is, joined to nothing.
    const parts = [...built, { ...built.find((p) => p.id === TIRE)!, id: LOOSE, part: '228-2500-017' }]
    const gravity = await startGravity(parts, [], shapesOf(parts))
    const find = (now: PlacedPart[], id: number) => now.find((p) => p.id === id)!
    const gone = (id: number, from: PlacedPart[], to: PlacedPart[]) => add(find(to, id).position, find(from, id).position, -1)
    wait(gravity, 1.5)
    gravity.switchMotor(SHOULDER)
    const left = wait(gravity, 0.5)
    const lifted = gone(CLAW, parts, left)
    expect(lifted[1]).toBeGreaterThan(20)
    expect(find(left, LOOSE).position[1]).toBeLessThan(15)
    // The camera goes by the robot, not by what fell out of it.
    expect(gravity.middle()[1]).toBeGreaterThan(50)

    const motion = startMotion(parts, [], shapesOf(parts), left)
    for (const p of motion.parts()) expect(distance(p.position, find(left, p.id).position), `part ${p.id}`).toBeLessThan(0.1)
    expect([CLAW, LOOSE].map(motion.canMove)).toEqual([true, false])
    for (const id of gravity.clicks()) motion.switchMotor(id)
    for (let i = 0; i < 30; i++) motion.advance(1 / 60, null)
    const on = motion.parts()
    expect(dot(gone(CLAW, left, on), lifted)).toBeGreaterThan(20 * 20)
    expect(motion.isStalled()).toBe(false)

    // A hand takes the arm from there, once its motor is off.
    for (const id of [SHOULDER, SHOULDER]) motion.switchMotor(id)
    const [from, at] = [find(on, CLAW).position, motion.spotIn(CLAW, find(on, CLAW).position)]
    for (let i = 1; i <= 30; i++) motion.advance(1 / 60, { id: CLAW, at, to: add(from, [0, -40, 0], i / 30) })
    expect(gone(CLAW, on, motion.parts())[1]).toBeLessThan(-20)
    for (const id of [BRAIN, LOOSE]) expect(distance(find(motion.parts(), id).position, find(left, id).position), `part ${id}`).toBeLessThan(0.01)
  })

  test('gears turn a wheel 25 times as fast as their motor', async () => {
    const spot = (i: number, z: number): Vec3 => [-44.45 + 38.1 * i, 82.45, z]
    const [SLOW, FAST] = [12, 21]
    const parts = [
      ...stand.map((p) => (p.id === 1 ? p : { ...p, position: add(p.position, [0, 0, p.id === 2 ? 114.3 : 57.15]) })),
      lay(7, '228-2560', add(spot(0, -3.301), [9.525, 0, 0]), turn([1, 0, 0], Math.PI / 2)), lay(8, '060', add(spot(0, -3.175), [6.35, 6.35, 0])), lay(9, '060', add(spot(0, -3.175), [-6.35, -6.35, 0])),
      ...[0, 1, 2].map((i) => lay(10 + i * 5, '120', spot(i, 15.875))), lay(SLOW, '215', spot(0, 6.35)),
      lay(16, '213', spot(1, 6.35)), lay(17, '215', spot(1, 12.7)), lay(22, '213', spot(2, 12.7)), lay(FAST, '164', spot(2, 31.75)),
    ]
    const gravity = await startGravity(parts, [], shapesOf(parts))
    gravity.switchMotor(7)
    const turned = [0, 0]
    const angles = () => [SLOW, FAST].map((id) => 2 * Math.atan2(...(([, , z, w]) => [z, w] as const)(gravity.parts().find((p) => p.id === id)!.rotation)))
    let before = angles()
    for (let i = 0; i < 240; i++) {
      gravity.advance(1 / 120)
      const now = angles()
      now.forEach((a, k) => (turned[k] += least(a - before[k])))
      before = now
    }
    expect(Math.abs(turned[0]) / Math.PI).toBeCloseTo(2, 1)
    expect(turned[1] / turned[0]).toBeCloseTo(25, 0)
  })

  // Motion had the next two to itself. Now that robots only move with their weight, they are checked here.
  test('a motor on one side of a differential turns its case half as far, while the motor on the other side holds', async () => {
    const [STAND, CASE, LEFT, RIGHT] = [1, 2, 3, 4]
    const [X, Y]: Vec3[] = [[1, 0, 0], [0, 1, 0]]
    const middle: Vec3 = [0, 0, 28.575]
    const parts = [
      lay(STAND, '059', [0, 0, 0]), lay(9, '059', [0, 0, 57.15]), lay(10, '070', [69.85, 69.85, 53.975]), lay(11, '070', [-69.85, 69.85, 53.975]),
      lay(CASE, '245', [0, 0, 12.7], turn(Y, -Math.PI / 2)), lay(LEFT, '119', [0, 0, 9.525]), lay(RIGHT, '119', [0, 0, 47.625]),
      ...[NO_TURN, turn(X, Math.PI), turn(Y, Math.PI / 2)].map((rotation, i) => lay(5 + i, '463', middle, rotation)), lay(8, '117', add(middle, [-12.7, 0, 0]), turn(Y, Math.PI / 2)),
      ...[-1, 1].flatMap((way, i) => [
        lay(20 + i, '228-2560', [9.525, 0, 28.575 + way * 31.876], turn(X, (way * -Math.PI) / 2)),
        ...[1, -1].map((side, k) => lay(22 + 2 * i + k, '060', [6.35 * side, 6.35 * side, 28.575 + way * 31.75])),
      ]),
    ]
    const gravity = await startGravity(parts, [], shapesOf(parts))
    wait(gravity, 1) // it has no feet, so it lies down first
    gravity.switchMotor(20)
    /** How each stands as seen from the stand, which may still rock. */
    const facing = () => {
      const now = new Map(gravity.parts().map((p) => [p.id, p.rotation]))
      return [LEFT, CASE, RIGHT].map((id) => compose(inverse(now.get(STAND)!), now.get(id)!))
    }
    const turned = [0, 0, 0]
    let before = facing()
    for (let i = 0; i < 60; i++) {
      gravity.advance(1 / 60)
      const now = facing()
      now.forEach((q, k) => (turned[k] += (([, , z, w]) => (2 * Math.atan(z / w) * 180) / Math.PI)(compose(q, inverse(before[k])))))
      before = now
    }
    expect(turned.map((degrees) => Math.round(Math.abs(degrees) / 10) * 10)).toEqual([180, 90, 0])
  })

  test('a hand turns a sprocket, and the chain takes the other one along', async () => {
    const [PLATE, HELD] = [1, 5]
    const gravity = await startGravity(drive, [], shapesOf(drive))
    const start = wait(gravity, 1.5)
    const find = (now: PlacedPart[], id: number) => now.find((p) => p.id === id)!
    const [middle, arm]: Vec3[] = [find(start, HELD).position, [0, 12, 0]]
    const at = gravity.spotIn(HELD, add(middle, arm))!
    // A third of the way around, in four seconds.
    for (let i = 1; i <= 240; i++) gravity.advance(1 / 60, { id: HELD, at, to: add(middle, rotate(turn([0, 0, 1], (i * Math.PI) / 360), arm)) })
    const now = gravity.parts()
    for (const id of [HELD, SPROCKET]) {
      const [, , z, w] = compose(find(now, id).rotation, inverse(find(start, id).rotation))
      expect((2 * Math.atan(z / w) * 180) / Math.PI, `sprocket ${id}`).toBeCloseTo(120, 0)
    }
    expect(distance(find(now, PLATE).position, find(start, PLATE).position)).toBeLessThan(1)
  })

  // The engine turned a robot around the wrong point once, so that its wheels went 45 mm into the floor.
  test('a robot that tips over stays on top of the floor', async () => {
    const library = shapesOf(drivetrain)
    const over = turn([1, 0, 0], 1.13)
    const tipped = drivetrain.map((p): PlacedPart => ({ ...p, position: rotate(over, p.position), rotation: compose(over, p.rotation) }))
    const lowest = (parts: PlacedPart[]) => Math.min(...parts.map((p) => spanAlong(p, library.get(p.part)!, [0, 1, 0])[0]))
    const gravity = await startGravity(raised(tipped, 5 - lowest(tipped)), [], library)
    for (let frame = 0; frame < 60; frame++) {
      gravity.advance(1 / 60)
      expect(lowest(gravity.parts())).toBeGreaterThan(-3)
    }
  })

  // Points of its outline that lie in a line came out a hair beside it at this tilt, and the engine found no solid around them.
  test('a robot that lies tilted starts, and comes to rest on the floor', async () => {
    const parts = read('clawbot-gen1', 'src/demos')
    const library = shapesOf(parts)
    const over = turn([0, 0, -1], (40 * Math.PI) / 180)
    const { at, turned, isStill } = await letFall(parts, 8, parts.map((p): PlacedPart => ({ ...p, position: rotate(over, p.position), rotation: compose(over, p.rotation) })))
    expect(isStill).toBe(true)
    const lowest = Math.min(...parts.map((p) => spanAlong({ ...p, position: at(p.id), rotation: turned(p.id) }, library.get(p.part)!, [0, 1, 0])[0]))
    expect(Math.abs(lowest)).toBeLessThan(1)
  })

  test('what is too light to matter goes along with what it is on, but not what a belt turns', () => {
    const [SHAFT, PULLEY] = [7, 8]
    const parts = [...stand, lay(SHAFT, '117', [6.35, 82.45, 3.175]), lay(PULLEY, '163', [6.35, 82.45, 6.35])]
    const bodies = (belted?: Set<number>) => findBodies(parts, shapesOf(parts), false, belted).bodies.map((b) => b.length)
    expect([bodies(), bodies(new Set([PULLEY]))]).toEqual([[8], [6, 2]])
  })

  test('nothing to drop is fine', async () => {
    expect((await letFall([])).isStill).toBe(true)
    expect((await startGravity([], [], new Map())).middle()).toEqual([0, 0, 0])
  })
})
