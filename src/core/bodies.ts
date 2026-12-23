import { spanAlong } from './blocking.ts'
import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { HALF_PITCH } from './shape.ts'
import { findJoints, inWorld } from './snap.ts'
import { add, cross, distance, dot, flatten, inverse, length, rotate, times, type Vec3 } from './vec.ts'

/** Turns the shaft in its socket. Every other socket turns with its shaft. */
const MOTOR = '228-2560'
/** The chain link with a pad over its bar, on its +y side. */
const TREAD = '228-2500-231'
/** How many degrees a link bends on the next until they meet, measured in the CAD: their plates, a pad and the next link, or both their pads. */
const BEND = { plates: 96, pad: 27, pads: 1 }
/** The two halves of a turntable, which have no connectors for each other. Each lies flat across the axis it turns on. */
const TURNTABLES: Record<string, Vec3> = {
  '228-2500-191': [0, 1, 0], '228-2500-193': [0, 1, 0], // small
  '228-2500-194': [0, 1, 0], '228-2500-195': [0, 1, 0], // large
  '228-2500-197': [0, 1, 0], '228-2500-199': [0, 1, 0], '228-2500-200': [0, 1, 0], '228-2500-196': [0, 0, 1], '228-2500-202': [0, 0, 1], // XL
}

/** The size of a ball and the sockets it turns in. */
const BALL = 9

/** Two bodies that can only turn against each other, around a line. */
export interface Hinge {
  /** Indices of the two bodies. */
  between: [number, number]
  /** Where it is on each of them. Only chain links can be apart, and then they are pulled together. */
  at: [Vec3, Vec3]
  axis: Vec3
  /** What turns in what. A pin grips its hole and a motor holds its shaft back. */
  kind: 'pin' | 'motor' | 'shaft' | 'link'
  /** How far the second body can turn back and on from where it is, in radians around `axis`. Only chain links stop each other. */
  stops: [number, number] | null
}

// Lengths are millimetres and masses grams, so a torque of 1e9 is a newton metre.
export const GRAVITY = 9810
/** What it takes to turn a hinge. Judged by feel, not measured: a long beam on one pin droops and a short one stays up. */
export const GRIP: Record<Hinge['kind'], number> = { shaft: 2e4, pin: 5e6, motor: 3e7, link: 0 }

export interface Bodies {
  /** Parts that move as one. */
  bodies: PlacedPart[][]
  hinges: Hinge[]
  /** Indices of the bodies that are links of a closed chain around a sprocket. */
  loops: Set<number>
}

/** A hinge between two parts, by their ids. */
interface Turning extends Pick<Hinge, 'at' | 'axis' | 'kind'> {
  a: number
  b: number
}

export const isLink = (part: Part) => part.connectors.some((c) => c.lean === 0)

/** Keeps track of which ids belong together. Each group goes by the id that leads it. */
function createGroups(ids: number[]) {
  const leads = new Map(ids.map((id) => [id, id]))
  function leadOf(id: number): number {
    let lead = id
    while (leads.get(lead) !== lead) lead = leads.get(lead)!
    for (let next = id; next !== lead; ) [next] = [leads.get(next)!, leads.set(next, lead)] // so that the next look is short
    return lead
  }
  return { leadOf, merge: (a: number, b: number) => void leads.set(leadOf(a), leadOf(b)) }
}

/** Sorts parts into bodies that move as one, and finds the hinges between them. */
export function findBodies(parts: PlacedPart[], library: Map<string, Part>): Bodies {
  const byId = new Map(parts.map((p) => [p.id, p]))
  const connectorsOf = (id: number) => library.get(byId.get(id)!.part)!.connectors
  const joints = findJoints(parts, library)

  const { leadOf, merge: weld } = createGroups(parts.map((p) => p.id))
  const turning: Turning[] = []
  const heldPins = new Set<number>()
  const onSprocket = new Set<number>()
  for (const { male, female } of joints) {
    const [a, b] = [male[0], female[0]]
    const [peg, hole] = [connectorsOf(a)[male[1]], connectorsOf(b)[female[1]]]
    if (peg.lean || hole.lean) {
      onSprocket.add(peg.lean ? b : a)
      continue // only its teeth hold chain on a sprocket
    }
    const { at, dir: axis } = inWorld(peg, byId.get(a)!)
    const turns = (kind: Hinge['kind'], to = at) => turning.push({ a, b, at: [at, to], axis, kind })
    if (peg.lean === 0) turns('link', inWorld(hole, byId.get(b)!).at)
    else if (peg.kind === 'pin') {
      // A pin turns with the first part it is in. Without this, parts held together by many pins would only be linked through each pin.
      if (heldPins.has(a) || connectorsOf(a).some((c) => c.kind !== 'pin')) turns('pin')
      else {
        heldPins.add(a)
        weld(a, b)
      }
    } else if (hole.kind === 'hole') turns('shaft')
    else if (hole.kind === 'socket' && byId.get(b)!.part === MOTOR) turns('motor')
    // A tread belt goes around more than one wheel, and each turns inside it.
    else if (hole.size === BALL || (hole.kind === 'tire' && connectorsOf(b).filter((c) => c.kind === 'tire').length > 1)) turns('shaft')
    else weld(a, b)
  }
  const tables = parts.filter((p) => TURNTABLES[p.part])
  tables.forEach((p, i) => {
    const axis = rotate(p.rotation, TURNTABLES[p.part])
    for (const q of tables.slice(i + 1)) {
      const isAround = distance(p.position, q.position) < 4 && Math.abs(dot(axis, rotate(q.rotation, TURNTABLES[q.part]))) > 0.999
      if (isAround && p.part !== q.part) turning.push({ a: p.id, b: q.id, at: [p.position, p.position], axis, kind: 'shaft' })
    }
  })
  // The battery has no connectors at all. It stays in what is around it.
  const middleOf = (p: PlacedPart) => add(p.position, rotate(p.rotation, times(add(...library.get(p.part)!.box), 0.5)))
  for (const p of parts.filter((p) => !library.get(p.part)!.connectors.length)) {
    const around = parts.find((q) => {
      const [low, high] = library.get(q.part)!.box
      const spot = rotate(inverse(q.rotation), add(middleOf(p), q.position, -1))
      return q !== p && spot.every((v, k) => v > low[k] && v < high[k])
    })
    if (around) weld(p.id, around.id)
  }
  turning.push(...closeChains(parts, library, new Set(joints.flatMap((j) => [j.male.join(), j.female.join()]))))

  // Two bodies that share more than one line can't turn at all, so they are one body. That can lock others in turn.
  const isSameLine = (a: Turning, b: Turning) =>
    Math.abs(dot(a.axis, b.axis)) > 0.999 && distance(flatten(a.at[0], a.axis), flatten(b.at[0], a.axis)) < 0.3
  let between = new Map<string, Turning[]>()
  function weldLocked() {
    for (let isDone = false; !isDone; ) {
      isDone = true
      between = Map.groupBy(
        turning.filter(({ a, b }) => leadOf(a) !== leadOf(b)),
        ({ a, b }) => [leadOf(a), leadOf(b)].sort((x, y) => x - y).join(),
      )
      for (const [first, ...rest] of between.values()) {
        if (rest.every((h) => isSameLine(first, h))) continue
        weld(first.a, first.b)
        isDone = false
      }
      // Neither can three in a triangle.
      const beside = Map.groupBy([...between.values()].flatMap(([h]) => [{ from: leadOf(h.a), to: leadOf(h.b), h }, { from: leadOf(h.b), to: leadOf(h.a), h }]), ({ from }) => from)
      for (const [one] of isDone ? between.values() : []) {
        for (const two of beside.get(leadOf(one.a)) ?? []) {
          const three = beside.get(leadOf(one.b))?.find(({ to }) => to === two.to)
          if (!three || ![two.h, three.h].every((h) => Math.abs(dot(h.axis, one.axis)) > 0.999)) continue
          const [u, v] = [two.h, three.h].map((h) => flatten(add(h.at[0], one.at[0], -1), one.axis))
          if (length(cross(u, v)) < 1) continue
          weld(one.a, one.b)
          weld(one.a, two.to)
          isDone = false
        }
      }
    }
  }
  weldLocked()
  // A pin holds what hangs from it if its weight can't turn it. Many small bodies would only shake, and take longer.
  // shortcut: something loose that lands on such a part can't turn it either. Upgrade by looking again when bodies touch.
  const masses = new Map([...new Set(parts.map((p) => p.part))].map((id) => [id, massOf(library.get(id)!)]))
  const pulls = parts.map((p) => {
    const low = spanAlong(p, library.get(p.part)!, [0, 1, 0])[0]
    return { lead: leadOf(p.id), middle: middleOf(p), low, weight: [0, -GRAVITY * masses.get(p.part)!, 0] as Vec3 }
  })
  const pinned = [...between.values()].filter((shared) => shared.every((h) => h.kind === 'pin'))
  const firm = pinned.filter(([pin, ...rest]) => {
    const others = [...between.values()].flat().filter((h) => h !== pin && !rest.includes(h))
    const { leadOf: sideOf, merge } = createGroups(pulls.map((p) => p.lead))
    for (const { a, b } of others) merge(leadOf(a), leadOf(b))
    const sides = [pin.a, pin.b].map((id) => sideOf(leadOf(id)))
    // On a way round, as in a linkage, other joints can turn it too.
    const torqueOf = (side: number) =>
      pulls.reduce((sum, { lead, middle, weight }) => (sideOf(lead) === side ? sum + dot(cross(add(middle, pin.at[0], -1), weight), pin.axis) : sum), 0)
    const lows = sides.map((side) => pulls.reduce((least, { lead, low }) => (sideOf(lead) === side ? Math.min(least, low) : least), Infinity))
    // The floor would push on the lower side.
    const hangs = (i: number) => Math.abs(pin.axis[1]) > 0.999 || lows[i] > lows[1 - i] + 1
    return sides[0] !== sides[1] && sides.some((side, i) => hangs(i) && Math.abs(torqueOf(side)) < GRIP.pin)
  })
  for (const [{ a, b }] of firm) weld(a, b)
  weldLocked()

  const members = Map.groupBy(parts, (p) => leadOf(p.id))
  const indexOf = new Map([...members.keys()].map((lead, i) => [lead, i]))
  const bodyOf = (id: number) => indexOf.get(leadOf(id))!

  // A closed chain has as many hinges as links.
  const links = turning.filter((h) => h.kind === 'link')
  const { leadOf: chainOf, merge } = createGroups(parts.map((p) => p.id))
  for (const { a, b } of links) merge(a, b)
  const loops = new Set<number>()
  for (const [chain, hinges] of Map.groupBy(links, ({ a }) => chainOf(a))) {
    const ids = parts.map((p) => p.id).filter((id) => chainOf(id) === chain)
    if (hinges.length >= ids.length && ids.some((id) => onSprocket.has(id))) for (const id of ids) loops.add(bodyOf(id))
  }

  const wayOf = (id: number) => {
    const [eye, bar] = (['tire', 'rim'] as const).map((kind) => connectorsOf(id).find((c) => c.kind === kind && c.lean === 0)!.at)
    return rotate(byId.get(id)!.rotation, add(bar, eye, -1))
  }
  function stopsOf({ a, b, axis }: Turning): [number, number] {
    const bend = Math.atan2(dot(cross(wayOf(a), wayOf(b)), axis), dot(wayOf(a), wayOf(b)))
    const [back, on] = [-1, 1].map((to) => {
      const hasPad = (id: number) => byId.get(id)!.part === TREAD && dot(cross(axis, wayOf(id)), rotate(byId.get(id)!.rotation, [0, 1, 0])) * to > 0
      const most = !hasPad(a) ? BEND.plates : hasPad(b) ? BEND.pads : BEND.pad
      return Math.max((most * Math.PI) / 180, bend * to) // links built past it stay as they are
    })
    return [Math.max(-Math.PI, -back - bend), Math.min(Math.PI, on - bend)]
  }

  return {
    bodies: [...members.values()],
    hinges: [...between.values()].map((shared) => {
      const [{ a, b, at, axis, kind }] = shared
      return { between: [bodyOf(a), bodyOf(b)], at, axis, kind: shared.some((h) => h.kind === 'motor') ? 'motor' : kind, stops: kind === 'link' ? stopsOf(shared[0]) : null }
    }),
    loops,
  }
}

/**
 * Hinges for chain that is up to a link too long. The snap points can't close it, because its ends run past each other,
 * but in the hand they clip together and the chain sags. Chain that is too short stays open.
 */
function closeChains(parts: PlacedPart[], library: Map<string, Part>, used: Set<string>): Turning[] {
  const bars: { id: number; at: Vec3; dir: Vec3 }[] = []
  const eyes: { id: number; at: Vec3; along: Vec3 }[] = []
  for (const p of parts) {
    const own = library.get(p.part)!.connectors
    const [bar, eye] = (['rim', 'tire'] as const).map((kind) => own.findIndex((c) => c.kind === kind && c.lean === 0))
    if (bar < 0) continue
    const [start, end] = [inWorld(own[bar], p), inWorld(own[eye], p)]
    if (!used.has([p.id, bar].join())) bars.push({ id: p.id, at: start.at, dir: start.dir })
    if (!used.has([p.id, eye].join())) eyes.push({ id: p.id, at: end.at, along: add(end.at, start.at, -1) })
  }
  return eyes.flatMap(({ id, at, along }): Turning[] => {
    const found = bars.findIndex((bar) => {
      const gap = add(bar.at, at, -1)
      const isLevel = Math.abs(dot(gap, bar.dir)) < 1 && Math.abs(dot(along, bar.dir)) < 0.1
      return bar.id !== id && isLevel && length(gap) < HALF_PITCH + 0.1 && dot(gap, along) <= 0
    })
    if (found < 0) return []
    const [bar] = bars.splice(found, 1)
    return [{ a: bar.id, b: id, at: [bar.at, at], axis: bar.dir, kind: 'link' }]
  })
}

/** Grams per cubic millimetre: ABS plastic. It makes a Smart Motor 59 g, where VEX says 75 g. */
const DENSITY = 0.00105

/** Grams, going by the closed surface of the part. */
export function massOf({ positions, indices }: Part): number {
  const corner = (i: number): Vec3 => [positions[indices[i] * 3], positions[indices[i] * 3 + 1], positions[indices[i] * 3 + 2]]
  let volume = 0
  for (let i = 0; i < indices.length; i += 3) volume += dot(corner(i), cross(corner(i + 1), corner(i + 2))) / 6
  return volume * DENSITY
}
