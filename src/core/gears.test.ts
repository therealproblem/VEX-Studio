import { describe, expect, test } from 'vitest'
import { findMeshes, meet, pushOf } from './gears.ts'
import type { PlacedPart } from './project.ts'
import { add, compose, cross, dot, NO_TURN, turn, type Quat, type Vec3 } from './vec.ts'

const [X, Y, Z]: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
const place = (id: number, part: string, position: Vec3 = [0, 0, 0], rotation: Quat = NO_TURN): PlacedPart => ({ id, part: `228-2500-${part}`, position, rotation })
/** Turned by `base`, then this much of a tooth further around `axis`. */
const on = (axis: Vec3, teeth: number, part = 0.5, base: Quat = NO_TURN) => compose(turn(axis, (2 * Math.PI * part) / teeth), base)
const [LEFT, RIGHT, DOWN] = [turn(Y, -Math.PI / 2), turn(Y, Math.PI / 2), turn(X, -Math.PI / 2)]

// Everywhere the real parts were found to fit together without a tooth of one inside the other.
const FITS: [string, string, string, Vec3, Quat][] = [
  ['a small gear and a large one', '213', '214', [25.4, 0, 0], NO_TURN],
  ['two gears of a size', '227', '227', [25.4, 0, 0], on(Z, 24)],
  ['high strength gears', '2181', '2180', [19.05, 0, 0], on(Z, 8)],
  ['gears with fine teeth', '461', '462', [19.05, 0, 0], on(Z, 36)],
  ['a crown gear and a gear', '218', '213', [19.05, 0, -9.525], on(X, 12, 0.5, RIGHT)],
  ['a crown gear and a larger one', '218', '227', [19.05, 0, -15.875], on(X, 24, 0.5, RIGHT)],
  ['bevel gears', '244', '244', [0, 0, 0], on(X, 18, 0.5, RIGHT)],
  ['high strength bevel gears', '463', '463', [0, 0, 0], on(X, 12, 0.5, RIGHT)],
  ['gears at a right angle', '250', '252', [9.525, 0, 22.225], on(X, 36, 0.5, LEFT)],
  ['the same gears side by side', '250', '252', [25.4, 0, 0], on(Z, 36)],
  ['a ring and a gear in it', '247', '213', [25.4, 0, 0], on(Z, 12)],
  ['a turntable and a gear in it', '202', '213', [12.7, 0, 0], on(Z, 12)],
  ['a rack and a gear', '1472', '213', [0, 9.525, 0], NO_TURN],
  ['the older rack and a gear', '216', '213', [0.509, 18.16, 62.48], NO_TURN],
  ['a worm and a gear', '219', '227', [19.05, 0, 9.525], on(Y, 24, 0.125, DOWN)],
]
describe('gears mesh', () => {
  test.each(FITS)('%s', (_, a, b, position, rotation) => {
    // Whichever comes first.
    const all = [place(1, a), place(2, b, position, rotation)]
    for (const parts of [all, all.toReversed()]) {
      const found = findMeshes(parts)
      expect(found).toHaveLength(1)
      expect(meet(found[0]).off).toBeCloseTo(0, 1)
    }
  })

  test.each(FITS)('%s push each other along one line', (_, a, b, position, rotation) => {
    const [mesh] = findMeshes([place(1, a), place(2, b, position, rotation)])
    const [{ ends, step }, { at, dir }] = [meet(mesh), pushOf(mesh)]
    // How fast each goes there if one tooth a second goes by. A gear that turns on has its next tooth sooner, a rack later.
    const [one, two] = mesh.teeth.map((t, i) => (t.kind === 'rack' ? step * dot(t.axis, dir) : dot(cross(t.axis, add(at, t.at, -1)), dir) / ends[i].rate))
    expect(one / two).toBeCloseTo(1, 1)
  })
})

test.each<[string, string, string, Vec3, Quat]>([
  ['their teeth differ in size', '2182', '214', [38.1, 0, 0], NO_TURN],
  ['they are a hole apart', '213', '214', [31.75, 0, 0], NO_TURN],
  ['one is a layer behind the other', '213', '214', [25.4, 0, 6.35], NO_TURN],
  ['a gear is on the back of a crown gear', '218', '213', [19.05, 0, 9.525], on(X, 12, 0.5, RIGHT)],
  ['a gear is on the back of a rack', '1472', '213', [0, -3.175, 0], NO_TURN],
  ['a gear is past the end of a rack', '1472', '213', [38.1, 9.525, 0], NO_TURN],
  ['they only lie across each other', '213', '214', [6.35, 0, 19.05], RIGHT],
  ['only one has teeth for a right angle', '250', '214', [9.525, 0, 22.225], LEFT],
  ['a worm is on the shaft of a gear', '219', '213', [0, 0, 9.525], NO_TURN],
])('gears do not mesh when %s', (_, a, b, position, rotation) => {
  expect(findMeshes([place(1, a), place(2, b, position, rotation)])).toEqual([])
})
