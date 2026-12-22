import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { spanAlong } from '../../src/core/blocking.ts'
import { CABLE, fitCables, layCables } from '../../src/core/cables.ts'
import type { Part } from '../../src/core/part.ts'
import { parseProject, type Cable, type PlacedPart } from '../../src/core/project.ts'
import { tightest } from '../../src/core/route.ts'
import { add, cross, distance, dot, inverse, length, rotate, times, turn, unit, type Vec3 } from '../../src/core/vec.ts'

/** Further away than this doesn't matter. Millimetres. */
const NEAR = 10
const folder = 'vex-cad/parts'

/** Points in the middle of a cord, from its rings of 14. */
function middles(shape: Part): Vec3[] {
  const count = shape.colors[0].count / (14 * 6) + 1
  return Array.from({ length: count }, (_, i) => {
    const ring = Array.from({ length: 14 }, (_, k) => shape.positions.slice((i * 14 + k) * 3, (i * 14 + k) * 3 + 3) as Vec3)
    return ring.reduce<Vec3>((sum, p) => add(sum, p, 1 / 14), [0, 0, 0])
  })
}

const lengthOf = (cord: Vec3[]) => cord.slice(1).reduce((sum, p, i) => sum + distance(p, cord[i]), 0)

/** Distance from a point to a triangle. */
function toTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const toLine = (from: Vec3, to: Vec3) => {
    const way = add(to, from, -1)
    const t = Math.min(1, Math.max(0, dot(add(p, from, -1), way) / (dot(way, way) || 1)))
    return distance(p, add(from, way, t))
  }
  const normal = cross(add(b, a, -1), add(c, a, -1))
  if (length(normal) > 1e-9) {
    const inside = [[a, b], [b, c], [c, a]].every(([from, to]) => dot(cross(add(to, from, -1), add(p, from, -1)), normal) >= 0)
    if (inside) return Math.abs(dot(add(p, a, -1), unit(normal)))
  }
  return Math.min(toLine(a, b), toLine(b, c), toLine(c, a))
}

describe.skipIf(!existsSync(`${folder}/index.json`))('cables around real parts', () => {
  const place = (id: number, part: string, position: Vec3, rotation: PlacedPart['rotation'] = [0, 0, 0, 1]): PlacedPart => ({ id, part, position, rotation })
  const parts = [
    ...parseProject(readFileSync('e2e/drivetrain.json', 'utf8')).parts,
    place(101, '228-2540', [69.85, 72, -92], turn([0, 1, 0], Math.PI / 2)), // Robot Brain, across the top
    place(102, '228-3012', [69.85, 60, 60]), // Color Sensor, in front with its port facing away
    place(103, '228-2677', [69.85, 100, -92]), // Bumper Switch, on top of the brain
  ]
  const cable = (id: number, port: number, to: number): Cable => ({ id, ends: [{ part: 101, port }, { part: to, port: 0 }] })
  const cables = [cable(201, 0, 5), cable(202, 6, 21), cable(203, 3, 102), cable(204, 9, 103)]
  const library = new Map<string, Part>()

  test('they keep clear of every part, of the floor and of each other', () => {
    for (const id of new Set([...parts.map((p) => p.part), CABLE])) library.set(id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8')))
    const cords = layCables(cables, parts, parts, library).map(({ part }) => middles(library.get(part)!))
    const floor = Math.min(...parts.map((p) => spanAlong(p, library.get(p.part)!, [0, 1, 0])[0]))
    cords.forEach((cord, i) => {
      // Near its plugs, a cord is inside the port.
      const free = cord.filter((p) => distance(p, cord[0]) > 18 && distance(p, cord.at(-1)!) > 18)
      let closest = [NEAR, 0]
      for (const p of parts) {
        const { positions, indices, box } = library.get(p.part)!
        const reach = distance(...box) / 2 + NEAR
        const middle = add(p.position, rotate(p.rotation, times(add(...box), 0.5)))
        // In the part's own coordinates, so only the few points of the cord have to be moved.
        const near = free.filter((q) => distance(q, middle) < reach).map((q) => rotate(inverse(p.rotation), add(q, p.position, -1)))
        if (!near.length) continue
        const corner = (k: number) => [0, 1, 2].map((n) => positions[indices[k] * 3 + n]) as Vec3
        for (let t = 0; t < indices.length; t += 3) {
          const [a, b, c] = [corner(t), corner(t + 1), corner(t + 2)]
          const size = Math.max(distance(a, b), distance(a, c))
          for (const q of near) {
            if (distance(q, a) - size > closest[0]) continue
            const off = toTriangle(q, a, b, c)
            if (off < closest[0]) closest = [off, p.id]
          }
        }
      }
      expect(closest[0], `cable ${cables[i].id} and part ${closest[1]}`).toBeGreaterThan(2.5)
      for (const other of cords.slice(i + 1)) expect(Math.min(...other.flatMap((q) => free.map((p) => distance(p, q))))).toBeGreaterThan(4)
      expect(Math.min(...cord.map((p) => p[1]))).toBeGreaterThan(floor)
      expect(tightest(cord.slice(1, -1))).toBeGreaterThan(9)
      expect(lengthOf(cord)).toBeLessThan(2 * distance(cord[0], cord.at(-1)!) + 60)
    })
    const fits = [...fitCables(cables, parts, library).values()]
    expect(fits.map((f) => f.size)).toEqual([300, 300, 300, 200])
    expect(cords).toHaveLength(4)
  })
})
