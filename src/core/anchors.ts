import { loopAnchors, loopOf, snagOf } from './loops.ts'
import type { Part } from './part.ts'
import type { Cable, PlacedPart, PortRef } from './project.ts'
import { isRope, reaches, ropeAnchors, ropeLength, type Anchor } from './ropes.ts'
import { findJoints } from './snap.ts'
import { add, anySide, distance, flatten, length, rotate, unit, type Vec3 } from './vec.ts'

/** What goes from one point to another instead of joining: saved like a cable, but with a part of its own. */
export const tieOf = (part: string) => (isRope(part) ? 'rope' : loopOf(part)?.kind)

const anchorsOf = (shape: Part, tie: string) => (isRope(tie) ? ropeAnchors(shape) : loopAnchors(shape, loopOf(tie)!.kind))

/** The place an end of a rope, belt or band is on, in world space, or null if there is none. */
export function anchorAt(placed: PlacedPart | undefined, port: number, tie: string, library: Map<string, Part>): Anchor | null {
  const shape = placed && library.get(placed.part)
  const own = shape && anchorsOf(shape, tie)[port]
  if (!own) return null
  const { position, rotation } = placed
  return { ...own, at: add(position, rotate(rotation, own.at)), axis: rotate(rotation, own.axis), ...(own.out && { out: rotate(rotation, own.out) }) }
}

/** Where a dot can be seen: on a spool's drum or the end of a pin, from the middle of the ring, in the slot of a hook, from its bottom, or on the rim of a pulley, from its groove. */
const DOT = { spool: 7.5, tip: 3.2, slot: 2, rim: 2.5 }

/** Where to show the dot of an anchor. Inside a pulley or a standoff it would be hidden, so there it is on top. */
function dotOf({ at, axis, out, radius = 0 }: Anchor, isTip = false, isPulley = false): Vec3 {
  if (out) return add(at, out, radius ? -radius - DOT.slot : DOT.spool)
  if (isTip) return add(at, axis, DOT.tip)
  if (radius < 3) return at
  const up = flatten([0, 1, 0], axis)
  return add(at, length(up) > 0.1 ? unit(up) : anySide(axis), radius + (isPulley ? DOT.rim : 0))
}

type Spot = PortRef & { at: Vec3; anchor: Anchor }
const keyOf = ({ part, port }: PortRef) => [part, port].join()
const known = new WeakMap<PlacedPart[], Map<string, Spot[]>>()

/** Every place among the parts that nothing else is joined to. */
function freeSpots(parts: PlacedPart[], tie: string, library: Map<string, Part>): Spot[] {
  const byKind = known.get(parts) ?? new Map<string, Spot[]>()
  known.set(parts, byKind)
  const before = byKind.get(tieOf(tie)!)
  if (before) return before
  const taken = new Set(findJoints(parts, library).map(({ male }) => male.join()))
  const spots = parts.flatMap((p) => {
    const shape = library.get(p.part)
    return !shape ? [] : anchorsOf(shape, tie).flatMap((_, port) => {
      const spot = { part: p.id, port }
      const anchor = taken.has(keyOf(spot)) ? null : anchorAt(p, port, tie, library)
      return anchor ? [{ ...spot, anchor, at: dotOf(anchor, shape.connectors[port]?.kind === 'pin' && shape.connectors[port].tip, tieOf(tie) === 'belt') }] : []
    })
  })
  byKind.set(tieOf(tie)!, spots)
  return spots
}

/** Every place an end of this rope, belt or band can still go. With `from`, only those that suit its other end there. */
export function openAnchors(parts: PlacedPart[], cables: Cable[], from: PortRef | null, tie: Part, library: Map<string, Part>): (PortRef & { at: Vec3 })[] {
  const used = new Set([...cables.flatMap((c) => (c.rope ? c.ends : [])), ...(from ? [from] : [])].map(keyOf))
  const spots = freeSpots(parts, tie.id, library)
  const start = from && spots.find((s) => keyOf(s) === keyOf(from))?.anchor
  const loop = loopOf(tie.id)
  const suits = (end: Anchor) => !start || (loop ? !snagOf(loop, [start, end]) : reaches(ropeLength(tie), distance(start.at, end.at)))
  return spots.filter((s) => !used.has(keyOf(s)) && suits(s.anchor))
}
