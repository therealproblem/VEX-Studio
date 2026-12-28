import { existsSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { TEETH } from '../../src/core/gears.ts'
import type { Part } from '../../src/core/part.ts'
import { add, cross, dot, rotate, turn, unit, type Vec3 } from '../../src/core/vec.ts'

// The VEX files stay off git, so this check only runs where the parts have been converted.
const folder = 'vex-cad/parts'

/** Whether a point is inside a part: a ray from it leaves through one side more often than it enters. */
function createInside({ positions, indices }: Part) {
  const corner = (i: number): Vec3 => [positions[indices[i] * 3], positions[indices[i] * 3 + 1], positions[indices[i] * 3 + 2]]
  const ray = unit([0.137, 0.721, 0.679]) // along no side of any part
  const sides = Array.from({ length: indices.length / 3 }, (_, t) => {
    const [a, b, c] = [0, 1, 2].map((k) => corner(3 * t + k))
    const [ab, ac] = [add(b, a, -1), add(c, a, -1)]
    const p = cross(ray, ac)
    return { a, ab, ac, p, size: dot(ab, p) }
  }).filter(({ size }) => Math.abs(size) > 1e-12)
  return (from: Vec3) => {
    let out = 0
    for (const { a, ab, ac, p, size } of sides) {
      const to: Vec3 = [from[0] - a[0], from[1] - a[1], from[2] - a[2]] // written out, as this runs millions of times
      const u = (to[0] * p[0] + to[1] * p[1] + to[2] * p[2]) / size
      if (u < 0 || u > 1) continue
      const q = cross(to, ab)
      const v = dot(ray, q) / size
      if (v >= 0 && u + v <= 1 && dot(ac, q) / size > 0) out += Math.sign(-size)
    }
    return out !== 0
  }
}

test.skipIf(!existsSync(folder)).each(Object.keys(TEETH))('the teeth of %s are where its CAD has them', { timeout: 30_000 }, (id) => {
  const isInside = createInside(JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8')))
  for (const { count, radius, at, axis, side, step, reach } of TEETH[id]) {
    const spotAt = (tooth: number, out: number) => (step ? add(add(at, side, out), axis, tooth * step) : add(at, rotate(turn(axis, (2 * Math.PI * tooth) / count), side), out))
    // At their ends some racks have a hole instead.
    const teeth = step ? [-1, 0, 1].map((k) => k * Math.round((0.7 * reach!) / step)) : Array.from({ length: count }, (_, k) => k)
    const shareAt = (out: number) => Math.min(...[0, 0.5].map((more) => teeth.filter((k) => isInside(spotAt(k + more, out)) === !more).length / teeth.length))
    // Some teeth end just below the circle on which they meet others, and some start there. A crank arm has none around its arm.
    expect(Math.max(shareAt(radius), shareAt(radius - 0.5))).toBeGreaterThanOrEqual(id === '228-2500-246' ? 0.75 : 1)
  }
})
