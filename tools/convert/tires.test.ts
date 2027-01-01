import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { findBlocking } from '../../src/core/blocking.ts'
import { planSplit } from '../../src/core/explode.ts'
import type { Part } from '../../src/core/part.ts'
import { parseProject, type PlacedPart } from '../../src/core/project.ts'
import { checkSteps, planSteps } from '../../src/core/steps.ts'
import { add, distance, dot, rotate, times, turnBetween, type Vec3 } from '../../src/core/vec.ts'

const folder = 'vex-cad/parts'

// Each finger of the older Clawbot's claw has a small tire stretched around its tip. Only a wheel fastens a tire, so Steps took the two
// for loose parts. And a ring can't get past the pins that stick out of a fingertip, so their steps didn't work either.
test.skipIf(!existsSync(`${folder}/index.json`))('Steps puts a tire on the finger that it is stretched around, over the pins at its tip', { timeout: 15_000 }, () => {
  const [TIRE, BEAMS, ROOT, PLATE, WALL] = [271, [261, 264], 254, 193, 900]
  const { parts, steps } = parseProject(readFileSync('src/demos/clawbot-gen1.json', 'utf8'))
  const library = new Map<string, Part>([...new Set(parts.map((p) => p.part))].map((id) => [id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))]))
  const find = (id: number) => parts.find((p) => p.id === id)!
  const blocking = findBlocking(parts, library)
  const plan = checkSteps(steps!, parts, library, blocking)
  const step = steps!.findIndex((s) => s.parts.includes(TIRE))
  expect([plan.loose, plan.blocked.has(step), plan.floating.has(step)]).toEqual([[], false, false])
  expect(planSteps(parts, library, blocking).stuck).toEqual([])

  // It comes off along its hole, past the end of the finger. The beams that go through it aren't in its way then, as they are where
  // a round tire cuts through them. Split apart it stays with the finger, just off the beam that it is on.
  const off = plan.partsOff.get(TIRE)!
  const hole = rotate(find(TIRE).rotation, library.get(find(TIRE).part)!.connectors[0].dir)
  expect([Math.abs(dot(off.dir, hole)) > 0.999, dot(off.dir, add(find(ROOT).position, find(TIRE).position, -1)) < 0]).toEqual([true, true])
  expect(BEAMS.filter((id) => blocking.blockers(TIRE, off.dir).has(id))).toEqual([])
  const moves = planSplit(plan, parts, library)
  const moved = (id: number) => moves.get(id)!.reduce<Vec3>((sum, m) => add(sum, m.by), [0, 0, 0])
  expect(distance(add(moved(TIRE), moved(BEAMS[0]), -1), times(off.dir, off.travel))).toBeLessThan(0.01)

  // A plate across the end of the finger is too large to pull a tire over, and the other way is the whole finger.
  const { box } = library.get(find(PLATE).part)!
  const sizes = box[1].map((high, k) => high - box[0][k])
  const rotation = turnBetween(sizes.map((size) => +(size === Math.min(...sizes))) as Vec3, off.dir)
  const wall: PlacedPart = { id: WALL, part: find(PLATE).part, rotation, position: add(add(find(TIRE).position, off.dir, 20), rotate(rotation, times(add(...box), 0.5)), -1) }
  expect(findBlocking([...parts, wall], library).wayOut(new Set([TIRE]), new Set([...parts.map((p) => p.id), WALL]))).toBeNull()
})
