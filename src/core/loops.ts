import type { Part } from './part.ts'
import { hang, type Anchor } from './ropes.ts'
import { HALF_PITCH, PIN_HOLE_RADIUS } from './shape.ts'
import { add, anySide, cross, distance, dot, flatten, length, mean, times, unit, type Vec3 } from './vec.ts'

/** A belt goes around two pulleys, and a rubber band around two pins or standoffs. Millimetres, measured in the CAD. */
export interface Loop {
  kind: 'belt' | 'band'
  /** Once around, when nothing pulls on it. */
  long: number
  wide: number
  thick: number
}
const loop = (kind: Loop['kind'], radius: number, wide: number, thick: number): Loop => ({ kind, long: 2 * Math.PI * radius, wide, thick })
const LOOPS = new Map([
  ['228-2500-221', loop('belt', 15, 2, 2)],
  ['228-2500-222', loop('belt', 20, 2, 2)],
  ['228-2500-223', loop('belt', 25, 2, 2)],
  ['228-2500-224', loop('belt', 30, 2, 2)],
  ['228-2500-1225', loop('belt', 15, 2, 2)],
  ['228-2500-468', loop('band', 29.3, 3.2, 2)],
  ['228-2500-474', loop('band', 28.8, 6.2, 1)],
  ['228-2500-475', loop('band', 29.3, 6.2, 2)],
  ['228-2500-470', loop('band', 56.4, 6.2, 1.5)],
])
export const loopOf = (part: string) => LOOPS.get(part)

/** How many times its own length each can be. VEX doesn't say, so these are guesses. The largest pulleys side by side need 1.24. */
const STRETCH = { belt: 1.3, band: 3 }
/** A belt this much too long still counts as tight. */
const SLACK = 0.98
/** How far out of line two pulleys can be, in millimetres. */
const ASKEW = 1
/** A band slips off if it pulls along what it is on, rather than across: the cosine of just under 45 degrees. */
const SLIPS = 0.75

/** How deep the groove of each pulley is, from the middle. They all lie flat across z. */
const PULLEYS = new Map([['228-2500-1413', 3.2], ['228-2500-163', 5], ['228-2500-164', 10], ['228-2500-165', 15], ['228-2500-166', 20]])
const STANDOFF_RADIUS = 3.2
/** In the Rubber Band Anchor a band goes through the slot and around its bottom, from one face to the other. */
const HOOK = { part: '228-2500-157', anchor: { at: [1.6, 5.2, 0], axis: [Math.SQRT1_2, Math.SQRT1_2, 0], out: [Math.SQRT1_2, -Math.SQRT1_2, 0], radius: 3.05 } satisfies Anchor }

/** Every place a loop can go on a part. Those on pins go by connector and the others come after, so a saved one can count on the order. */
export function loopAnchors({ id, connectors }: Part, kind: Loop['kind']): (Anchor | null)[] {
  if (kind === 'belt') return PULLEYS.has(id) ? [{ at: [0, 0, 0], axis: [0, 0, 1], radius: PULLEYS.get(id) }] : []
  const pins = connectors.map((c) => (c.kind === 'pin' ? { at: c.at, axis: c.dir, radius: PIN_HOLE_RADIUS } : null))
  return [...pins, ...(id === HOOK.part ? [HOOK.anchor] : alongStandoff(connectors))]
}

/** The layers of a standoff between the pins at its ends. */
function alongStandoff(connectors: Part['connectors']): Anchor[] {
  const [a, b] = connectors
  if (connectors.length !== 2 || connectors.some((c) => c.kind !== 'pin') || dot(a.dir, b.dir) > -0.999) return []
  const axis = unit(add(b.at, a.at, -1))
  const layers = Math.floor(distance(a.at, b.at) / HALF_PITCH + 0.1) - 1
  return Array.from({ length: layers }, (_, i) => ({ at: add(a.at, axis, (i + 1) * HALF_PITCH), axis, radius: STANDOFF_RADIUS }))
}

/** Points on the bend around each end. */
const BEND = 16

/** The way around each end, from the straight stretch that arrives to the one that leaves. */
function bendsOf({ thick }: Loop, ends: [Anchor, Anchor]) {
  const apart = distance(ends[0].at, ends[1].at)
  const radii = ends.map(({ radius }) => radius! + thick / 2)
  const [a, b] = ends.map(({ at, axis }, i) => {
    const pull = flatten(add(ends[1 - i].at, at, -1), axis)
    const towards = length(pull) > 0.01 ? unit(pull) : anySide(axis)
    // It goes further around the larger of the two.
    const half = Math.PI / 2 + Math.asin(Math.max(-1, Math.min(1, (radii[i] - radii[1 - i]) / apart)))
    const points = Array.from({ length: BEND + 1 }, (_, k) => {
      const angle = half * ((2 * k) / BEND - 1)
      return add(add(at, towards, -radii[i] * Math.cos(angle)), cross(axis, towards), radii[i] * Math.sin(angle))
    })
    return { points, long: 2 * half * radii[i] }
  })
  const [first, last] = [a.points[0], a.points.at(-1)!]
  const straight = distance(last, b.points[0]) + distance(b.points.at(-1)!, first)
  const crossed = distance(last, b.points.at(-1)!) + distance(b.points[0], first)
  if (crossed < straight) b.points.reverse()
  return { a: a.points, b: b.points, long: a.long + b.long + Math.min(straight, crossed) }
}

/** How long a loop is when it is pulled tight around both ends. */
export const around = (loop: Loop, ends: [Anchor, Anchor]) => bendsOf(loop, ends).long

export type Snag = 'far' | 'near' | 'askew'

/** What keeps a loop from staying around both ends, if anything. */
export function snagOf(loop: Loop, ends: [Anchor, Anchor]): Snag | undefined {
  const [a, b] = ends
  const way = add(b.at, a.at, -1)
  const apart = length(way)
  if (apart < a.radius! + b.radius!) return 'near'
  const isAskew =
    loop.kind === 'belt'
      ? Math.abs(dot(a.axis, b.axis)) < 0.999 || Math.abs(dot(way, a.axis)) > ASKEW
      : ends.some(({ axis, out }, i) => Math.abs(dot(way, axis)) > apart * SLIPS || (out && dot(way, out) * (i ? -1 : 1) < 0))
  if (isAskew) return 'askew'
  const stretch = around(loop, ends) / loop.long
  if (stretch > STRETCH[loop.kind]) return 'far'
  return loop.kind === 'belt' && stretch < SLACK ? 'near' : undefined // a loose band just hangs
}

/** Points on a straight stretch, so that a band can twist from one end to the other. */
const TWIST = 8

/** The way a loop goes around both ends and back to where it starts, and which way it is wide. If it is too long, its lower side hangs. */
export function wrap(loop: Loop, ends: [Anchor, Anchor]): { path: Vec3[]; sides: Vec3[] } {
  const { a, b, long } = bendsOf(loop, ends)
  const stretches: [Vec3, Vec3][] = [[a.at(-1)!, b[0]], [b.at(-1)!, a[0]]]
  const [there, back] = stretches.map(([from, to]) => mean([from, to])[1])
  const [out, home] = stretches.map(([from, to], i) => {
    const isLower = i === (there < back ? 0 : 1)
    if (isLower && long < loop.long - 0.1) return hang(from, to, distance(from, to) + loop.long - long)
    return Array.from({ length: TWIST + 1 }, (_, k) => add(from, add(to, from, -1), k / TWIST))
  })
  const { axis } = ends[0]
  const other = times(ends[1].axis, dot(axis, ends[1].axis) < 0 ? -1 : 1)
  const between = (way: Vec3[], from: Vec3, to: Vec3) => way.map((_, i) => unit(add(times(from, 1 - i / (way.length - 1)), to, i / (way.length - 1)))).slice(1, -1)
  return {
    path: [...a, ...out.slice(1, -1), ...b, ...home.slice(1, -1)],
    sides: [...a.map(() => axis), ...between(out, axis, other), ...b.map(() => other), ...between(home, other, axis)],
  }
}
