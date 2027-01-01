import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { CABLE, openingsIn, tethersOf } from '../../src/core/cables.ts'
import { startCords } from '../../src/core/cords.ts'
import { startGravity } from '../../src/core/gravity.ts'
import { startMotion } from '../../src/core/motion.ts'
import type { Part } from '../../src/core/part.ts'
import { parseProject, type PlacedPart, type Pose } from '../../src/core/project.ts'
import { goThrough, tightest } from '../../src/core/route.ts'
import { add, compose, distance, NO_TURN, rotate, turn, unit, type Vec3 } from '../../src/core/vec.ts'

// The VEX files stay off git, so these checks only run where the parts have been converted.
const folder = 'vex-cad/parts'
function read(file: string) {
  const { parts, cables = [] } = parseProject(readFileSync(`src/demos/${file}.json`, 'utf8'))
  const library = new Map([...new Set([...parts.map((p) => p.part), CABLE])].map((id): [string, Part] => [id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))]))
  return { parts, cables, library }
}
/** Laying a robot's cables takes a second, and is only done once for the same parts. */
const robots = new Map<string, ReturnType<typeof read>>()
function load(file: string) {
  if (!robots.has(file)) robots.set(file, read(file))
  return robots.get(file)!
}
const farthest = (a: Vec3[], b: Vec3[]) => Math.max(...a.map((p, i) => distance(p, b[i])))

describe.skipIf(!existsSync(folder))('cables on robots that move', () => {
  test.each([
    ['clawbot', 53, 211, 'Motion'],
    ['clawbot', 53, 211, 'Gravity'],
    ['clawbot-gen1', 114, 301, 'Motion'],
    ['clawbot-gen1', 114, 301, 'Gravity'],
  ])('the cable to the claw of %s goes around everything as its arm moves, and lies still with it (motor %i, cable %i, %s)', async (file, arm, id, mode) => {
    const { parts, cables, library } = load(file)
    const engine = mode === 'Motion' ? startMotion(parts, cables, library) : await startGravity(parts, cables, library, parts, tethersOf(cables, parts, library))
    const cords = startCords(parts, cables, library, engine.bodyOf)
    const way = () => cords.ways().get(id)!
    const neat = way()
    function run(pictures: number, clicks: number) {
      for (let i = 0; i < clicks; i++) engine.switchMotor(arm)
      for (let i = 1; i <= pictures; i++) {
        const before = way()
        engine.advance(1 / 60, null)
        cords.move(engine.parts())
        expect(farthest(way(), before)).toBeLessThan(12)
        expect(tightest(way())).toBeGreaterThan(5) // laid neatly it is 7 or more
        if (i % 15) continue
        const [now, spots] = [way(), openingsIn(engine.parts()).map((o) => o.spot)]
        const open = now.filter((p) => [now[0], now.at(-1)!].every((end) => distance(p, end) > 9)) // a plug is always in its port
        expect(goThrough([open], engine.parts(), library)).toEqual([false])
        for (const spot of spots) expect(Math.min(...now.map((p) => distance(p, spot)))).toBeLessThan(3)
      }
    }
    run(mode === 'Motion' ? 75 : 45, 1) // under gravity, further down the engine lets the arm sink into the brain a little
    expect(farthest(way(), neat)).toBeGreaterThan(40)
    run(60, 1)
    run(60, 1)
    const before = way()
    run(30, 0)
    expect(farthest(way(), before)).toBeLessThan(0.5)
  })

  test('cables come to rest whatever has happened to their parts', () => {
    const { parts, cables, library } = load('clawbot')
    const { bodyOf } = startMotion(parts, cables, library)
    const cords = startCords(parts, cables, library, bodyOf)
    let seed = 1
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5
    const some = (): Vec3 => [random(), random(), random()]
    let poses = new Map([...new Set(bodyOf.values())].map((body): [number, Pose] => [body, { position: [0, 0, 0], rotation: NO_TURN }]))
    const thrown = () => parts.map((p): PlacedPart => {
      const { position, rotation } = poses.get(bodyOf.get(p.id)!)!
      return { ...p, position: add(position, rotate(rotation, p.position)), rotation: compose(rotation, p.rotation) }
    })
    // They fly apart, and sink into the floor, where cables can't get out.
    for (let picture = 0; picture < 60; picture++) {
      poses = new Map([...poses].map(([body, { position, rotation }]) => [body, { position: add(add(position, some(), 40), [0, -3, 0]), rotation: compose(turn(unit(some()), random() / 2), rotation) }]))
      cords.move(thrown())
    }
    let pictures = 0
    while (cords.move(thrown()) && pictures < 200) pictures++
    expect(pictures).toBeLessThan(60)
    expect([...cords.ways().values()].flat(2).every(Number.isFinite)).toBe(true)
  })
})
