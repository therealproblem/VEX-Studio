import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import type { Part } from '../../src/core/part.ts'
import { parseProject } from '../../src/core/project.ts'
import { movedBy, planSplit } from '../../src/core/explode.ts'
import { findJoints, inWorld } from '../../src/core/snap.ts'
import { planSteps } from '../../src/core/steps.ts'
import { add, cross, distance, dot, flatten, rotate, times, type Vec3 } from '../../src/core/vec.ts'

const parts = parseProject(readFileSync('e2e/drivetrain.json', 'utf8')).parts
const folder = 'vex-cad/parts'

describe.skipIf(!existsSync(`${folder}/index.json`))('steps for the real drivetrain', () => {
  const library = new Map<string, Part>()
  const read = (id: string) => library.set(id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8')))
  if (existsSync(`${folder}/index.json`)) for (const id of new Set(parts.map((p) => p.part))) read(id)
  const byId = new Map(parts.map((p) => [p.id, p]))
  const nameOf = (id: number) => library.get(byId.get(id)!.part)!.name

  test('both sides are built together, in an order a person would use', () => {
    const { steps, stuck, loose } = planSteps(parts, library)
    expect([stuck, loose]).toEqual([[], []])
    expect(steps.flatMap((s) => s.parts).sort((a, b) => a - b)).toEqual(parts.map((p) => p.id))
    expect(steps.map((s) => `${s.parts.length} ${nameOf(s.parts[0])}`)).toEqual([
      '1 2x12 Beam',
      '4 1x1 Connector Pin',
      '2 2x Wide, 2x2 Corner Connector',
      '2 2x12 Beam',
      '4 1x1 Connector Pin',
      '4 4x Pitch Motor Shaft',
      '2 Smart Motor',
      '4 Rubber Shaft Collar',
      '4 Small Wheel Hub (44 mm)',
      '4 Tire (200 mm Travel)',
    ])
  })

  /** Checked with rays through the real triangles, which shares no code with the planner's grid. */
  test('no part passes through one that is still in place while it comes apart', () => {
    const { steps, partsOff } = planSteps(parts, library)
    const joints = findJoints(parts, library)
    const cornersOf = (id: number) => {
      const { positions } = library.get(byId.get(id)!.part)!
      const { position, rotation } = byId.get(id)!
      return Array.from({ length: positions.length / 3 }, (_, i) => add(position, rotate(rotation, [positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]])))
    }
    const placed: number[] = []
    let rays = 0
    for (const step of steps) {
      for (const id of step.parts) {
        const off = partsOff.get(id)
        if (!off) continue
        const reach = Math.min(off.room, 1e4)
        const points = cornersOf(id).filter((_, i) => i % 23 === 0)
        for (const other of placed) {
          const shared = joints.filter((j) => [j.male[0], j.female[0]].includes(id) && [j.male[0], j.female[0]].includes(other))
          const pegs = shared.map((j) => inWorld(library.get(byId.get(j.male[0])!.part)!.connectors[j.male[1]], byId.get(j.male[0])!))
          if (pegs.some((p) => p.kind === 'rim')) continue // a tire stretches over its hub
          const corners = cornersOf(other)
          const { indices } = library.get(byId.get(other)!.part)!
          const [low, high] = [Math.min, Math.max].map((pick) => [0, 1, 2].map((k) => corners.reduce((v, c) => pick(v, c[k]), corners[0][k])))
          const across = [0, 1, 2].filter((k) => Math.abs(off.dir[k]) < 0.5)
          const candidates = points.filter((p) => across.every((k) => p[k] > low[k] && p[k] < high[k]) && !pegs.some((peg) => distance(flatten(p, peg.dir), flatten(peg.at, peg.dir)) < (peg.kind === 'pin' ? 2.35 : 2.1)))
          if (!candidates.length) continue
          const [k1, k2] = across
          for (const from of candidates) {
            rays++
            for (let t = 0; t < indices.length; t += 3) {
              const [a, b, c] = [corners[indices[t]], corners[indices[t + 1]], corners[indices[t + 2]]]
              // Skip triangles the ray can't reach: all three corners on one side of it.
              if ((a[k1] < from[k1] && b[k1] < from[k1] && c[k1] < from[k1]) || (a[k1] > from[k1] && b[k1] > from[k1] && c[k1] > from[k1])) continue
              if ((a[k2] < from[k2] && b[k2] < from[k2] && c[k2] < from[k2]) || (a[k2] > from[k2] && b[k2] > from[k2] && c[k2] > from[k2])) continue
              const hit = hitAt(from, off.dir, a, b, c)
              if (hit > 0.35 && hit < reach) throw new Error(`${nameOf(id)} ${id} hits ${nameOf(other)} ${other} after ${hit.toFixed(2)} mm`)
            }
          }
        }
      }
      placed.push(...step.parts)
    }
    expect(rays).toBeGreaterThan(200)
  }, 60_000)

  test('split apart, every part ends up clear of the others, and at 0 nothing has moved', () => {
    const plan = planSteps(parts, library)
    const moves = planSplit(plan, parts, library)
    const at = (amount: number) => movedBy(moves, byId.keys(), plan.steps.length - 1, amount)
    for (const by of at(0).values()) expect(by).toEqual([0, 0, 0])
    const apart = at(1)
    const boxes = parts.map((p) => {
      const [low, high] = library.get(p.part)!.box
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i): Vec3 => [i & 1 ? high[0] : low[0], i & 2 ? high[1] : low[1], i & 4 ? high[2] : low[2]])
      const world = corners.map((c) => add(add(p.position, rotate(p.rotation, c)), apart.get(p.id)!))
      return { id: p.id, low: [0, 1, 2].map((k) => Math.min(...world.map((c) => c[k]))), high: [0, 1, 2].map((k) => Math.max(...world.map((c) => c[k]))) }
    })
    const touching = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => [0, 1, 2].every((k) => a.low[k] < b.high[k] && b.low[k] < a.high[k])).map((b) => `${nameOf(a.id)} ${a.id} and ${nameOf(b.id)} ${b.id}`))
    expect(touching).toEqual([])
  })
})

/** Distance along the ray to a triangle, or -1. */
function hitAt(from: Vec3, dir: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const [ab, ac] = [add(b, a, -1), add(c, a, -1)]
  const p = cross(dir, ac)
  const det = dot(ab, p)
  if (Math.abs(det) < 1e-9) return -1
  const t = times(add(from, a, -1), 1 / det)
  const u = dot(t, p)
  const q = cross(t, ab)
  const v = dot(dir, q)
  return u < 0 || v < 0 || u + v > 1 ? -1 : dot(ac, q)
}
