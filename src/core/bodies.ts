import { TEETH } from './gears.ts'
import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { HALF_PITCH } from './shape.ts'
import { findJoints, follow, inWorld } from './snap.ts'
import { add, cross, distance, dot, flatten, inverse, length, rotate, times, type Vec3 } from './vec.ts'

/** Turns the shaft in its socket. Every other socket turns with its shaft. */
export const MOTOR = '228-2560'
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
/** The line that a rail slides on, and how far it goes each way from its middle. */
const rail = (reach: number, at: Vec3 = [0, 0, 0]) => ({ isRail: true, at, along: [1, 0, 0] as Vec3, reach })
const bracket = (reach: number, along: Vec3) => ({ isRail: false, at: [0, 0, 0] as Vec3, along, reach })
/** What slides in what, which has no connectors for each other. Rails fit upright and upside down, but not on their side. */
const SLIDES: Record<string, ReturnType<typeof rail>> = {
  '228-2500-216': rail(31.8, [0.365, 5.46, 62.48]),
  '228-2500-1454': rail(124.65),
  '228-2500-1456': rail(31.7),
  '228-2500-1472': rail(35.75),
  '228-2500-1473': rail(38),
  '228-2500-217': bracket(12.55, [0, 0, 1]),
  '228-2500-1469': bracket(12.55, [1, 0, 0]),
  '228-2500-1470': bracket(6.2, [0, 0, 1]),
}

/** The size of a ball and the sockets it turns in. */
export const BALL = 9

/** Two bodies that can only turn against each other, around a line. A ball turns every way in its socket, and a rail slides along the line instead. */
export interface Hinge {
  /** Indices of the two bodies. */
  between: [number, number]
  /** Where it is on each of them. Only chain links can be apart, and then they are pulled together. */
  at: [Vec3, Vec3]
  axis: Vec3
  /** What turns in what. */
  kind: 'pin' | 'motor' | 'shaft' | 'ball' | 'link' | 'slide'
  /** How far the second body can turn back and on from where it is, in radians around `axis`, or slide along it. Only chain links and rails have stops. */
  stops: [number, number] | null
  /** The ids of the motors that turn it. */
  motors: number[]
}

// Lengths are millimetres and masses grams, so a torque of 1e9 is a newton metre.
export const GRAVITY = 9810
/** What it takes to turn a hinge, or to slide a rail. Judged by feel, not measured: a long beam on one pin droops and a short one stays up, and a wheel that hangs free stays as it is. Only that of a motor is about what VEX says it can do. */
export const GRIP: Record<Hinge['kind'], number> = { motor: 4e8, pin: 5e6, shaft: 1e5, ball: 0, link: 0, slide: 1e4 }
/** Under its weight, what is lighter than this and can't turn its only hinge goes along with what that is on. It would only shake, and take time. In grams. */
const LIGHT = 2

export interface Bodies {
  /** Parts that move as one. */
  bodies: PlacedPart[][]
  hinges: Hinge[]
  /** Indices of the bodies that are links of a closed chain around a sprocket. */
  loops: Set<number>
  /** Each link of chain and the next one, by their ids. */
  links: [number, number][]
}

/** A hinge between two parts, by their ids. */
interface Turning extends Pick<Hinge, 'at' | 'axis' | 'kind'> {
  a: number
  b: number
}

export const isLink = (part: Part) => part.connectors.some((c) => c.lean === 0)

/** Whether a spot is in the box around a part. */
export function isInside(spot: Vec3, { part, position, rotation }: PlacedPart, library: Map<string, Part>): boolean {
  const [low, high] = library.get(part)!.box
  return rotate(inverse(rotation), add(spot, position, -1)).every((v, k) => v > low[k] && v < high[k])
}

/** Keeps track of which ids belong together. Each group goes by the id that leads it. */
export function createGroups(ids: number[]) {
  const leads = new Map(ids.map((id) => [id, id]))
  function leadOf(id: number): number {
    let lead = id
    while (leads.get(lead) !== lead) lead = leads.get(lead)!
    for (let next = id; next !== lead; ) [next] = [leads.get(next)!, leads.set(next, lead)] // so that the next look is short
    return lead
  }
  return { leadOf, merge: (a: number, b: number) => void leads.set(leadOf(a), leadOf(b)) }
}

/**
 * Sorts parts into bodies that move as one, and finds the hinges between them. While a robot is `isHeld` in the hand instead of
 * left to its weight, what isn't joined to anything goes along with what it is in, unless its weight has taken it from its place
 * there: the parts are where they are built, and `now` tells where they are. Otherwise what is light goes along with what it is
 * on, but never what turns others: gears, wheels and what is `belted`.
 */
export function findBodies(parts: PlacedPart[], library: Map<string, Part>, isHeld = false, belted = new Set<number>(), now = parts): Bodies {
  const byId = new Map(parts.map((p) => [p.id, p]))
  const connectorsOf = (id: number) => library.get(byId.get(id)!.part)!.connectors
  const joints = findJoints(parts, library)

  const { leadOf, merge: weld } = createGroups(parts.map((p) => p.id))
  const turning: Turning[] = []
  /** Whether all its pins are on one line. A rack, or a flap for a tread, has them side by side. */
  const isPin = (id: number) => connectorsOf(id).every((c, _, [first]) => c.kind === 'pin' && length(flatten(add(c.at, first.at, -1), first.dir)) < 0.3)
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
      if (heldPins.has(a) || !isPin(a)) turns('pin')
      else {
        heldPins.add(a)
        weld(a, b)
      }
    } else if (hole.kind === 'hole') turns('shaft')
    else if (hole.kind === 'socket' && byId.get(b)!.part === MOTOR) turns('motor')
    else if (hole.size === BALL) turns('ball')
    // A tread belt goes around more than one wheel, and each turns inside it.
    else if (hole.kind === 'tire' && connectorsOf(b).filter((c) => c.kind === 'tire').length > 1) turns('shaft')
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
  const slides = parts.filter((p) => SLIDES[p.part]).map((p) => {
    const { isRail, at, along, reach } = SLIDES[p.part]
    return { id: p.id, isRail, at: add(p.position, rotate(p.rotation, at)), axis: rotate(p.rotation, along), up: rotate(p.rotation, [0, 1, 0]), reach }
  })
  const areInLine = (a: (typeof slides)[0], b: typeof a) =>
    [dot(a.axis, b.axis), dot(a.up, b.up)].every((v) => Math.abs(v) > 0.999) && length(flatten(add(a.at, b.at, -1), a.axis)) < 0.3
  // Racks that are pinned end to end slide as one.
  for (const { a, b } of turning) if (slides.some((r) => r.isRail && r.id === b && slides.some((s) => s.isRail && leadOf(s.id) === leadOf(a) && areInLine(r, s)))) weld(a, b)
  for (const a of slides.filter((s) => !s.isRail)) {
    for (const b of slides.filter((s) => s.isRail && areInLine(a, s) && distance(a.at, s.at) < a.reach + s.reach)) turning.push({ a: a.id, b: b.id, at: [a.at, a.at], axis: a.axis, kind: 'slide' })
  }
  const stands = new Map(now.map((p) => [p.id, p]))
  // The battery has no connectors at all, and a tire only one for its wheel. Each stays in what is around its middle: the battery
  // in its brain, and a tire that is on no wheel on what it is stretched around.
  const middleOf = (p: PlacedPart) => add(p.position, rotate(p.rotation, times(add(...library.get(p.part)!.box), 0.5)))
  const joined = new Set([...joints.flatMap(({ male, female }) => [male[0], female[0]]), ...turning.flatMap(({ a, b }) => [a, b])])
  const fitsOnlyWheels = (p: PlacedPart) => library.get(p.part)!.connectors.every((c) => c.kind === 'tire' && c.size !== BALL && c.lean === undefined)
  for (const p of parts.filter((p) => !joined.has(p.id) && (isHeld ? !TEETH[p.part] : fitsOnlyWheels(p)))) {
    const around = parts.find((q) => q !== p && isInside(middleOf(p), q, library))
    // shortcut: what has only slid a little in what it lies in is left behind too. Upgrade by taking along what lies in something now.
    if (around && distance(follow(p, around, stands.get(around.id)!).position, stands.get(p.id)!.position) < 0.3) weld(p.id, around.id)
  }
  turning.push(...closeChains(parts, library, new Set(joints.flatMap((j) => [j.male.join(), j.female.join()]))))

  // Two bodies that share more than one line can't turn at all, so they are one body. That can lock others in turn.
  // Only rails that slide side by side still can.
  const isSameLine = (a: Turning, b: Turning) => {
    const slides = [a, b].filter((h) => h.kind === 'slide').length
    return Math.abs(dot(a.axis, b.axis)) > 0.999 && (slides ? slides === 2 : distance(flatten(a.at[0], a.axis), flatten(b.at[0], a.axis)) < 0.3)
  }
  const pairOf = (a: number, b: number) => [leadOf(a), leadOf(b)].sort((x, y) => x - y).join()
  let between = new Map<string, Turning[]>()
  function weldLocked() {
    for (let isDone = false; !isDone; ) {
      isDone = true
      between = Map.groupBy(turning.filter(({ a, b }) => leadOf(a) !== leadOf(b)), ({ a, b }) => pairOf(a, b))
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
  /** Parts of the bodies that others turn on after that. They keep these, or two bodies could pass them to and fro forever. */
  const keepers = new Set<number>()
  const masses = new Map([...new Set(parts.map((p) => p.part))].map((id) => [id, massOf(library.get(id)!)]))
  /** What turns on one line in several bodies, like a shaft, lets those turn on that line as well. After this it is in the heaviest of them, whichever way it was put in. */
  function shareLine(): boolean {
    const isApart = ({ a, b }: Turning) => leadOf(a) !== leadOf(b)
    const beside = Map.groupBy(turning.filter(isApart).flatMap((h) => [h.a, h.b].map((id) => ({ lead: leadOf(id), h }))), ({ lead }) => lead)
    const keeping = new Set([...keepers].map(leadOf))
    const grams = new Map<number, number>()
    for (const { id, part } of parts) grams.set(leadOf(id), (grams.get(leadOf(id)) ?? 0) + masses.get(part)!)
    for (const [lead, own] of beside) {
      if (keeping.has(lead)) continue
      const otherOf = ({ a, b }: Turning) => (leadOf(a) === lead ? b : a)
      const rank = (h: Turning) => (h.kind === 'motor' ? Infinity : h.kind === 'ball' ? -1 : grams.get(leadOf(otherOf(h)))!)
      const [first, ...rest] = own.map(({ h }) => h).sort((a, b) => (rank(a) === rank(b) ? 0 : rank(b) - rank(a)))
      const others = rest.filter((h) => h.kind !== 'motor' && leadOf(otherOf(h)) !== leadOf(otherOf(first)))
      if (!others.length || first.kind === 'ball' || first.kind === 'slide' || !rest.every((h) => isSameLine(first, h))) continue
      for (const h of others) h[leadOf(h.a) === lead ? 'a' : 'b'] = otherOf(first)
      keepers.add(otherOf(first))
      return true
    }
    return false
  }
  weldLocked()
  while (shareLine()) weldLocked()
  const turnsOthers = ({ id, part }: PlacedPart) => TEETH[part] || belted.has(id) || connectorsOf(id).some((c) => c.kind === 'tire' || c.kind === 'rim')
  const light = isHeld ? [] : [...Map.groupBy(parts, (p) => leadOf(p.id))].flatMap(([lead, body]) => {
    const [shared, ...more] = [...between.values()].filter(([{ a, b }]) => leadOf(a) === lead || leadOf(b) === lead)
    const grams = body.reduce((sum, p) => sum + masses.get(p.part)!, 0)
    if (!shared || more.length || grams > LIGHT || !shared.every((h) => h.kind === 'pin' || h.kind === 'shaft') || body.some(turnsOthers)) return []
    const [{ a, b, at, axis, kind }] = shared
    const pull = body.reduce((sum, p) => add(sum, flatten(add(middleOf(p), at[0], -1), axis), GRAVITY * masses.get(p.part)!), [0, 0, 0] as Vec3)
    return length(pull) < GRIP[kind] ? [{ a, b, body }] : []
  })
  for (const { a, b } of light) weld(a, b)
  weldLocked()

  const isLight = new Set(light.flatMap(({ body }) => body))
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
  /** How far rails can slide before one leaves its bracket. More of them in a row count as one. */
  function slideStops(shared: Turning[]): [number, number] {
    const ranges = shared.map(({ a, b, axis }) => {
      const held = slides.find((s) => s.id === a)!
      const row = slides.filter((s) => s.isRail && leadOf(s.id) === leadOf(b) && areInLine(held, s)).map((s) => ({ middle: dot(add(s.at, held.at, -1), axis), reach: s.reach }))
      const back = Math.min(0, held.reach - Math.max(...row.map((r) => r.middle + r.reach)))
      const on = Math.max(0, -held.reach - Math.min(...row.map((r) => r.middle - r.reach)))
      return dot(axis, shared[0].axis) * (leadOf(b) === leadOf(shared[0].b) ? 1 : -1) > 0 ? [back, on] : [-on, -back]
    })
    return [Math.max(...ranges.map(([back]) => back)), Math.min(...ranges.map(([, on]) => on))]
  }

  return {
    // What went along with others because it is light comes last.
    bodies: [...members.values()].map((body) => [false, true].flatMap((is) => body.filter((p) => isLight.has(p) === is))),
    hinges: [...between.values()].map((shared) => {
      const { a, b, at, axis, kind } = shared.find((h) => h.kind !== 'ball') ?? shared[0]
      const motors = shared.filter((h) => h.kind === 'motor').map((h) => h.b)
      return {
        between: [bodyOf(a), bodyOf(b)],
        at,
        axis,
        kind: motors.length ? 'motor' : kind === 'ball' && shared.length > 1 ? 'shaft' : kind, // two balls leave a line
        stops: kind === 'link' ? stopsOf(shared[0]) : kind === 'slide' ? slideStops(shared) : null,
        motors,
      }
    }),
    loops,
    links: links.map(({ a, b }) => [a, b]),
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

/** Grams per cubic millimetre: ABS plastic. VEX's packs of beams weigh within 1 % of what this gives. */
const DENSITY = 0.00105
/**
 * Grams of what isn't plain plastic, by what VEX says on its shop and help pages. Tires only come in packs there, so what a pack
 * weighs more than its plastic is shared out among its tires by size.
 */
const WEIGHTS: Record<string, number> = {
  '228-2540': 322, // Robot Brain, with the battery and the radio that are drawn in it
  [MOTOR]: 75,
  '228-2536': 52, // Omni Wheel
  '228-2500-1402': 75, // Flywheel
  '228-2500-207': 3, '228-2500-210': 7, '228-2500-209': 25, '228-2500-212': 39, // Tires
  '228-2500-1951': 9, '228-2500-1952': 13, '228-2500-1957': 14, '228-2500-1958': 23, '228-2500-1956': 30, '228-2500-1954': 56, '228-2500-1955': 58, // Balloon Tires
  '228-2500-1960-1950': 21, '228-2500-1960-1953': 21, '228-2500-1961-1950': 30, '228-2500-1961-1953': 30, // Tread Belts
}

/** Grams, going by the closed surface of the part where VEX doesn't say. */
export function massOf({ id, positions, indices }: Part): number {
  if (WEIGHTS[id]) return WEIGHTS[id]
  const corner = (i: number): Vec3 => [positions[indices[i] * 3], positions[indices[i] * 3 + 1], positions[indices[i] * 3 + 2]]
  let volume = 0
  for (let i = 0; i < indices.length; i += 3) volume += dot(corner(i), cross(corner(i + 1), corner(i + 2))) / 6
  return volume * DENSITY
}
