import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { findBlocking } from '../../src/core/blocking.ts'
import type { Connector } from '../../src/core/connectors.ts'
import type { Part } from '../../src/core/part.ts'
import type { PlacedPart } from '../../src/core/project.ts'
import { canJoin, findJoints, inWorld, join, joinedTo } from '../../src/core/snap.ts'
import { checkSteps, planSteps } from '../../src/core/steps.ts'
import { distance, turn, type Quat, type Vec3 } from '../../src/core/vec.ts'

// The VEX files stay off git, so these checks only run where the parts have been converted.
const folder = 'vex-cad/parts'
const load = (id: string): Part => JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))
const [CHAIN, TREAD] = ['228-2500-230', '228-2500-231']
const SPROCKETS = { 8: '228-2500-232', 16: '228-2500-233', 24: '228-2500-235', 32: '228-2500-236', 40: '228-2500-237' }
const FLAT: Quat = [0, 0, 0, 1]
const plain = { view: [0, 0, -1] as Vec3, flip: false, spin: 0 }
const STEP_OUT = Math.PI / 2
const library = existsSync(folder) ? new Map([CHAIN, TREAD, ...Object.values(SPROCKETS)].map((id) => [id, load(id)])) : new Map<string, Part>()
const pointsOf = (p: PlacedPart) => library.get(p.part)!.connectors.map((c) => inWorld(c, p))
const eyes = (p: PlacedPart) => pointsOf(p).find((c) => c.kind === 'tire' && c.lean === 0)!

/** Snaps link after link to the end of the last, using only what the app offers there, until the chain is back at the start. */
function wrap(sprockets: PlacedPart[], part: string): PlacedPart[] {
  const own = library.get(part)!.connectors
  const gaps = sprockets.flatMap(pointsOf).filter((c) => c.lean && c.kind === 'tire')
  const links: PlacedPart[] = []
  const start = gaps.find((c) => c.side[1] > 0.999)!
  for (let at: Connector = start; !links.length || distance(at.at, start.at) > 0.1; at = eyes(links.at(-1)!)) {
    if (links.length > 200) throw new Error('The chain never closes')
    const gap = gaps.find((c) => distance(c.at, at.at) < 0.1)
    // Going round to the left, chain leaves the first sprocket at the bottom and the second one at the top.
    const isLeaving = sprockets.length > 1 && gap && Math.abs(gap.side[1]) > 0.999 && gap.side[1] > 0 === gap.at[0] > 1
    const target = gap ?? at
    const grip = own.find((c) => c.kind === 'rim' && canJoin(c, target))!
    links.push({ id: 100 + links.length, part, ...join(grip, { position: [0, 0, 0], rotation: FLAT }, target, { ...plain, spin: isLeaving ? STEP_OUT : 0 }) })
  }
  return links
}

const isMissing = !library.size

test.skipIf(isMissing).each(Object.entries(SPROCKETS))('chain wraps all the way around a %s tooth sprocket', (teeth, sprocket) => {
  const parts = [{ id: 1, part: sprocket, position: [0, 0, 0] as Vec3, rotation: FLAT }]
  parts.push(...wrap(parts, CHAIN))
  expect(parts).toHaveLength(Number(teeth) + 1)
  // Every hinge holds the next link, and sits in a gap with both the bar and the eyes around it.
  expect(findJoints(parts, library)).toHaveLength(Number(teeth) * 3)
})

test.skipIf(isMissing).each([
  ['chain', CHAIN],
  ['tank tread', TREAD],
])('a loop of %s around two sprockets is one piece that can be built in steps', (_, part) => {
  const sprockets = [0, 76.2].map((x, i) => ({ id: i + 1, part: SPROCKETS[16], position: [x, 0, 0] as Vec3, rotation: FLAT }))
  const parts = [...sprockets, ...wrap(sprockets, part)]
  expect(parts).toHaveLength(2 + 16 + 2 * 12)
  expect(joinedTo([1], findJoints(parts, library)).size).toBe(parts.length)
  const blocking = findBlocking(parts, library)
  const plan = planSteps(parts, library, blocking)
  expect([plan.stuck, plan.loose]).toEqual([[], []])
  const { blocked, floating } = checkSteps(plan.steps, parts, library, blocking)
  expect([blocked.size, floating.size]).toEqual([0, 0])
})

test.skipIf(isMissing)('a sprocket put on a chain fits two of its hinges, on the side it is turned to', () => {
  const chain = [0, 1, 2].map((i) => ({ id: i + 1, part: CHAIN, position: [0, 0, i * 6.35] as Vec3, rotation: FLAT }))
  const target = pointsOf(chain[1]).find((c) => c.size === 3.2)!
  const gap = library.get(SPROCKETS[16])!.connectors.find((c) => c.lean && c.kind === 'tire')!
  for (const above of [1, -1]) {
    const pose = { position: [0, 0, 0] as Vec3, rotation: turn([1, 0, 0], (above * Math.PI) / 2) }
    // Its first gap points along x, so stand the sprocket up with that gap down for above the chain, or up for below it.
    const stood = join({ ...gap, lean: undefined }, pose, { ...target, side: [0, -above, 0] }, plain)
    const sprocket = { id: 9, part: SPROCKETS[16], ...join(gap, stood, target, plain) }
    expect(Math.sign(sprocket.position[1])).toBe(above)
    const all = [...chain, sprocket]
    const joints = findJoints(all, library).filter(({ male, female }) => male[0] === 9 || female[0] === 9)
    const hinges = new Set(joints.map(({ male }) => Math.round(pointsOf(all.find((p) => p.id === male[0])!)[male[1]].at[2] / 6.35)))
    expect(hinges.size).toBe(2)
  }
})
