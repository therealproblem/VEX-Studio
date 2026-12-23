import type { Part } from './part.ts'
import { add, anySide, distance, flatten, length, unit, type Vec3 } from './vec.ts'

/** VEX's ropes. Each has a ring at both ends that goes over a pin or into a spool. */
const ROPES = new Set(['228-2500-430', '228-2500-436', '228-2500-438', '228-2500-442', '228-2500-448'])
export const isRope = (part: string) => ROPES.has(part)

/** Millimetres, all measured in the CAD: from the middle of a ring to where its cord comes out, and the cord itself. */
export const RING = 7.5
export const CORD_RADIUS = 0.6
/** Where the middle of a ring sits in the pocket of a spool, along its shaft. The pocket is open towards +y. */
const SPOOLS: Record<string, number> = { '228-2500-420': 3, '228-2500-421': 9.4 }

/** Where a rope's ring, a belt or a rubber band can go. */
export interface Anchor {
  /** The middle of what it goes around. */
  at: Vec3
  /** The way through the ring or loop. */
  axis: Vec3
  /** The way the cord or band has to leave. Left out where it can turn. */
  out?: Vec3
  /** How thick the thing is that a belt or band goes around. */
  radius?: number
}

/** By connector, so a saved rope can count on the order. */
export function ropeAnchors({ id, connectors }: Part): (Anchor | null)[] {
  if (SPOOLS[id]) return [{ at: [0, 0, SPOOLS[id]], axis: [0, 0, 1], out: [0, 1, 0] }]
  return connectors.map((c) => (c.kind === 'pin' ? { at: c.at, axis: c.dir } : null))
}

/** From the middle of one ring to the middle of the other, when the rope is pulled straight. */
export const ropeLength = ({ connectors: [a, b] }: Part) => distance(a.at, b.at)

/** Whether a rope this long gets from one point to the other. */
export const reaches = (rope: number, apart: number) => Math.round(apart) <= Math.round(rope)

/** How finely a hanging cord is drawn, in millimetres. */
const PIECE = 8

/**
 * The way a cord this long hangs from one point to the other. What would be below the floor lies on it, off to the side.
 * shortcut: it hangs through parts. Upgrade by routing it like a cable once ropes go over pulleys.
 */
export function hang(a: Vec3, b: Vec3, long: number): Vec3[] {
  const count = Math.max(16, Math.ceil(long / PIECE))
  const floor = Math.min(CORD_RADIUS, a[1], b[1])
  const level = flatten(add(b, a, -1), [0, 1, 0])
  const aside: Vec3 = length(level) > 1e-3 ? unit([level[2], 0, -level[0]]) : [1, 0, 0]
  const sagging = (sag: number) =>
    Array.from({ length: count + 1 }, (_, i) => {
      const t = i / count
      const [x, y, z] = add(add(a, add(b, a, -1), t), [0, -4 * sag * t * (1 - t), 0])
      return y < floor ? add([x, floor, z], aside, floor - y) : ([x, y, z] as Vec3)
    })
  const measure = (way: Vec3[]) => way.slice(1).reduce((sum, p, i) => sum + distance(p, way[i]), 0)
  let [low, high] = [0, long]
  if (distance(a, b) < long) for (let i = 0; i < 30; i++) measure(sagging((low + high) / 2)) < long ? (low = (low + high) / 2) : (high = (low + high) / 2)
  return sagging(low)
}

/** The way a rope's cord goes from ring to ring. Rings on a pin turn towards the pull. */
export function hangRope(ends: [Anchor, Anchor], long: number): Vec3[] {
  const loose = hang(ends[0].at, ends[1].at, long)
  const pulls = [add(loose[1], loose[0], -1), add(loose.at(-2)!, loose.at(-1)!, -1)]
  const [a, b] = ends.map(({ at, axis, out }, i) => {
    const pull = flatten(pulls[i], axis)
    return add(at, out ?? (length(pull) > 0.01 ? unit(pull) : anySide(axis)), RING)
  })
  return hang(a, b, long - 2 * RING)
}
