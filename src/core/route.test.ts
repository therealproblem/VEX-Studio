import { expect, test } from 'vitest'
import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { createRouter, goThrough, tightest } from './route.ts'
import { distance, type Vec3 } from './vec.ts'

/** A closed box, standing on the floor. */
function box(id: string, [x, y, z]: Vec3): Part {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? x : -x, i & 2 ? 2 * y : 0, i & 4 ? z : -z])
  const sides = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]]
  const indices = sides.flatMap(([a, b, c, d]) => [a, b, c, a, c, d])
  return { id, name: id, box: [[-x, 0, -z], [x, 2 * y, z]], connectors: [], positions: corners.flat(), normals: [], indices, colors: [] }
}
const library = new Map([box('wall', [5, 40, 60]), box('crate', [40, 40, 40])].map((p) => [p.id, p]))
const place = (id: number, part: string, position: Vec3 = [0, 0, 0]): PlacedPart => ({ id, part, position, rotation: [0, 0, 0, 1] })
const inside = (p: Vec3, [x, y, z]: Vec3, margin: number) => Math.abs(p[0]) < x + margin && p[1] < 2 * y + margin && Math.abs(p[2]) < z + margin
const lengthOf = (way: Vec3[]) => way.slice(1).reduce((sum, p, i) => sum + distance(p, way[i]), 0)

test('goes around a wall, clear of it and of the floor, without kinks', () => {
  const router = createRouter([place(1, 'wall')], library)
  const [a, b]: Vec3[] = [[-50, 40, 0], [50, 40, 0]]
  expect(router.isClear([a, [0, 40, 0], b])).toBe(false)
  const way = router.find(a, [1, 0, 0], b, [-1, 0, 0])
  expect([way[0], way.at(-1)]).toEqual([a, b])
  expect(way.some((p) => inside(p, [5, 40, 60], 2))).toBe(false)
  expect(Math.min(...way.map((p) => p[1]))).toBeGreaterThan(0)
  expect(tightest(way)).toBeGreaterThan(9)
  expect(lengthOf(way)).toBeLessThan(230)
})

test('a cord keeps clear of one that is already there, until that is taken away', () => {
  const router = createRouter([place(1, 'wall', [0, 0, 200])], library)
  const way: Vec3[] = [[-30, 40, 125], [0, 40, 125], [30, 40, 125]]
  expect(router.isClear(way)).toBe(true)
  router.lay(way)
  expect(router.isClear([[0, 40, 125]])).toBe(false)
  router.clear()
  expect(router.isClear([[0, 40, 125]])).toBe(true)
  expect(router.isClear([[0, 40, 200]])).toBe(false)
})

test('still finds an end when there is no clear way', () => {
  const router = createRouter([place(1, 'crate')], library)
  const way = router.find([0, 40, 0], [1, 0, 0], [100, 40, 0], [-1, 0, 0])
  expect([way[0], way.at(-1)]).toEqual([[0, 40, 0], [100, 40, 0]])
  expect(way.flat().every(Number.isFinite)).toBe(true)
})

test('tells a cord that goes through a part from one that goes around', () => {
  const wall = [place(1, 'wall')]
  const [a, b]: Vec3[] = [[-50, 40, 0], [50, 40, 0]]
  const around = createRouter(wall, library).find(a, [1, 0, 0], b, [-1, 0, 0])
  expect(goThrough([[a, b], around, [a, [-10, 40, 0]]], wall, library)).toEqual([true, false, false])
})

test('passes its stops in order, also one against a wall or inside a closed box, and goes through no part on the way', () => {
  const wall = [place(1, 'wall')]
  const [a, b]: Vec3[] = [[-50, 40, 0], [50, 40, 0]]
  const stops: Vec3[] = [[-8.5, 60, 30], [0, 95, 0], [30, 70, -20]]
  const way = createRouter(wall, library).find(a, [1, 0, 0], b, [-1, 0, 0], stops.map((at) => ({ at })))
  const passed = stops.map((stop) => way.findIndex((p) => distance(p, stop) < 1e-6))
  expect(passed.every((at, i) => at > (passed[i - 1] ?? 0))).toBe(true)
  expect(goThrough([way], wall, library)).toEqual([false])
  const inBox = createRouter([place(1, 'crate')], library).find([-90, 40, 0], [1, 0, 0], [90, 40, 0], [-1, 0, 0], [{ at: [0, 40, 0] }])
  expect(inBox.some((p) => distance(p, [0, 40, 0]) < 1e-6)).toBe(true)
  expect(inBox.flat().every(Number.isFinite)).toBe(true)
})
