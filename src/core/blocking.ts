import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { findJoints, inWorld, type Joint } from './snap.ts'
import { findStretched, stretchTires } from './stretch.ts'
import { anySide, cross, dot, inverse, rotate, tidy, times, type Vec3 } from './vec.ts'

/** Width of a grid cell. Parts beside each other leave gaps of 0.25 mm or more, so this keeps them apart. Millimetres. */
const CELL = 0.2
/** Parts resting on each other may overlap this much in the CAD without being in each other's way. Millimetres. */
const TOUCHING = 0.3
/** Overlaps smaller than this many cells (1 mm²) are only rounding. */
const FEWEST_CELLS = 25
/** Shadows are rounded to whole cells, so two can meet where the boxes around their parts are still this far apart. Millimetres. */
const SPARE = 4 * CELL
/**
 * How far around a joint's axis to ignore overlaps. Pins have a ridge (2.30 mm) that squeezes through the hole, and
 * rubber collars squeeze a shaft (2.03 mm). The stop ring on a motor shaft (2.40 mm) must still count.
 */
const SLIDES_WITHIN = { pin: 2.35, shaft: 2.1 }

/** What a part covers when seen along an axis: its lowest and highest point in each grid cell. */
interface Shadow {
  left: number
  top: number
  width: number
  height: number
  low: Float32Array
  high: Float32Array
  /** The lowest and highest point of all. */
  range: [number, number]
}

/** The axes are given in the part's own coordinates. */
function castShadow(shape: Part, u: Vec3, v: Vec3, along: Vec3): Shadow {
  const count = shape.positions.length / 3
  const [xs, ys, zs] = [new Float64Array(count), new Float64Array(count), new Float64Array(count)]
  let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity]
  for (let i = 0; i < count; i++) {
    const p: Vec3 = [shape.positions[i * 3], shape.positions[i * 3 + 1], shape.positions[i * 3 + 2]]
    xs[i] = dot(p, u) / CELL
    ys[i] = dot(p, v) / CELL
    zs[i] = dot(p, along)
    left = Math.min(left, Math.floor(xs[i]))
    right = Math.max(right, Math.ceil(xs[i]))
    top = Math.min(top, Math.floor(ys[i]))
    bottom = Math.max(bottom, Math.ceil(ys[i]))
  }
  const width = right - left
  const height = bottom - top
  const low = new Float32Array(width * height).fill(Infinity)
  const high = new Float32Array(width * height).fill(-Infinity)
  for (let t = 0; t < shape.indices.length; t += 3) {
    const [a, b, c] = [shape.indices[t], shape.indices[t + 1], shape.indices[t + 2]]
    const area = (xs[b] - xs[a]) * (ys[c] - ys[a]) - (xs[c] - xs[a]) * (ys[b] - ys[a])
    if (Math.abs(area) < 1e-9) continue // seen edge-on
    const fromY = Math.ceil(Math.min(ys[a], ys[b], ys[c]) - 0.5)
    const toY = Math.floor(Math.max(ys[a], ys[b], ys[c]) - 0.5)
    const fromX = Math.ceil(Math.min(xs[a], xs[b], xs[c]) - 0.5)
    const toX = Math.floor(Math.max(xs[a], xs[b], xs[c]) - 0.5)
    for (let y = fromY; y <= toY; y++) {
      for (let x = fromX; x <= toX; x++) {
        const [px, py] = [x + 0.5, y + 0.5]
        const toB = ((px - xs[a]) * (ys[c] - ys[a]) - (xs[c] - xs[a]) * (py - ys[a])) / area
        const toC = ((xs[b] - xs[a]) * (py - ys[a]) - (px - xs[a]) * (ys[b] - ys[a])) / area
        if (toB < -1e-9 || toC < -1e-9 || toB + toC > 1 + 1e-9) continue
        const depth = zs[a] + toB * (zs[b] - zs[a]) + toC * (zs[c] - zs[a])
        const cell = (y - top) * width + x - left
        if (depth < low[cell]) low[cell] = depth
        if (depth > high[cell]) high[cell] = depth
      }
    }
  }
  const range: Shadow['range'] = [low.reduce((a, b) => Math.min(a, b), Infinity), high.reduce((a, b) => Math.max(a, b), -Infinity)]
  return { left, top, width, height, low, high, range }
}

/** A direction and its opposite share an axis. */
function axisOf(dir: Vec3): { axis: Vec3; sign: 1 | -1 } {
  const first = dir.find((v) => Math.abs(v) > 1e-3)!
  return first > 0 ? { axis: dir, sign: 1 } : { axis: times(dir, -1), sign: -1 }
}
const keyOf = (v: Vec3) => v.map((n) => Math.round(n * 1000) + 0).join()

/** The lowest and highest point of a placed part along a direction, going by the box around it. */
export function spanAlong(placed: PlacedPart, shape: Part, dir: Vec3): [number, number] {
  const own = rotate(inverse(placed.rotation), dir)
  const at = dot(placed.position, dir)
  const [low, high] = shape.box
  const ends = own.map((d, i) => [low[i] * d, high[i] * d])
  return [at + ends.reduce((sum, e) => sum + Math.min(...e), 0), at + ends.reduce((sum, e) => sum + Math.max(...e), 0)]
}

/** How something comes off: slide along `dir`. It is clear of what held it after `travel` mm. */
export interface Move {
  dir: Vec3
  travel: number
  /** How far it can slide before hitting something. Infinity if nothing is in the way. */
  room: number
}

export interface Blocking {
  /** The parts that each part is joined to: at a joint, or as a tire and what it is stretched around. */
  joined: Map<number, Set<number>>
  /** Every part that would be hit if part `id` left in a straight line. `dir` must have length 1. */
  blockers(id: number, dir: Vec3): Set<number>
  /** The ways a part's joints let it slide. A part with no joints may go any of 6 ways. */
  directions(id: number): Vec3[]
  /** How far a group must slide to be clear of the parts in `left` that it is joined to. */
  travelOf(group: Set<number>, dir: Vec3, left: Set<number>): number
  /**
   * How to take `id` off while the parts in `left` are in place, or null if it can't come off alone. If it can't go
   * straight on, it must at least be able to leave another way once it is clear.
   */
  wayOut(id: number, left: Set<number>): Move | null
}

const SIDES: Vec3[] = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]
const STAY: Vec3 = [0, 0, 0]
/** Free space to leave once a part has come off what it was on. Millimetres. */
export const CLEARANCE = 10
/** Further than any robot is wide. Millimetres. */
const FURTHEST = 2000

/** Works out which parts are in each other's way. Answers are found when asked for, then kept. */
export function findBlocking(built: PlacedPart[], library: Map<string, Part>): Blocking {
  // A tire that is stretched around other parts has the shape of that.
  const stretched = findStretched(built, library)
  const parts = stretchTires(built, library, stretched)
  const joints = findJoints(parts, library)
  const byId = new Map(parts.map((p) => [p.id, p]))
  const shapeOf = (id: number) => library.get(byId.get(id)!.part)!
  const pairKey = (a: number, b: number) => `${Math.min(a, b)} ${Math.max(a, b)}`
  const between = new Map<string, Joint[]>()
  for (const joint of joints) {
    const key = pairKey(joint.male[0], joint.female[0])
    between.set(key, [...(between.get(key) ?? []), joint])
  }

  const shadows = new Map<string, Shadow>()
  type Seen = { shadow: Shadow; x: number; y: number; z: number }
  /** Every part seen along one axis: the box around each, and its shadow once that is asked for. */
  const scenes = new Map<string, { u: Vec3; v: Vec3; axis: Vec3; boxes: Map<number, [number, number][]>; see: (id: number) => Seen }>()
  function sceneAlong(axis: Vec3) {
    const key = keyOf(axis)
    const known = scenes.get(key)
    if (known) return known
    const u = anySide(axis)
    const v = cross(axis, u)
    /** From where to where the box around each part reaches: across the view both ways, and into it. */
    const boxes = new Map(parts.map((p) => [p.id, [u, v, axis].map((d) => spanAlong(p, library.get(p.part)!, d))]))
    const seen = new Map<number, Seen>()
    const see = (id: number) => {
      const earlier = seen.get(id)
      if (earlier) return earlier
      const p = byId.get(id)!
      const back = inverse(p.rotation)
      const own = [u, v, axis].map((d) => rotate(back, d)) as [Vec3, Vec3, Vec3]
      const shape = `${p.part} ${own.map(keyOf).join(' ')}`
      const shadow = shadows.get(shape) ?? castShadow(library.get(p.part)!, ...own)
      shadows.set(shape, shadow)
      const found = { shadow, x: Math.round(dot(p.position, u) / CELL) + shadow.left, y: Math.round(dot(p.position, v) / CELL) + shadow.top, z: dot(p.position, axis) }
      seen.set(id, found)
      return found
    }
    const scene = { u, v, axis, boxes, see }
    scenes.set(key, scene)
    return scene
  }

  function lookAlong(dir: Vec3) {
    const { axis, sign } = axisOf(dir)
    return { ...sceneAlong(axis), sign }
  }

  /** Whether `a` would hit `b` by moving `travel` along `dir`, having first been moved by `shift`. */
  function hits(a: number, b: number, dir: Vec3, travel = Infinity, shift = STAY, { axis, sign, u, v, boxes, see } = lookAlong(dir)): boolean {
    // Most parts are beside it, behind it or out of reach. The boxes around them can tell, which saves casting their shadows.
    const [[acrossOne, upOne, [nearOne, farOne]], [acrossTwo, upTwo, [nearTwo, farTwo]]] = [boxes.get(a)!, boxes.get(b)!]
    const [su, sv, sz] = [dot(shift, u), dot(shift, v), dot(shift, axis)]
    if (acrossOne[0] + su - SPARE >= acrossTwo[1] || acrossTwo[0] - SPARE >= acrossOne[1] + su || upOne[0] + sv - SPARE >= upTwo[1] || upTwo[0] - SPARE >= upOne[1] + sv) return false
    const joined = shift.every((n) => !n) ? between.get(pairKey(a, b)) : undefined
    if (!joined && (sign > 0 ? nearOne + sz >= farTwo - TOUCHING || farOne + sz + travel <= nearTwo : farOne + sz <= nearTwo + TOUCHING || nearOne + sz - travel >= farTwo)) return false

    const [one, two] = [see(a), see(b)]
    const [left, top] = [one.x + Math.round(su / CELL), one.y + Math.round(sv / CELL)]
    const [fromX, toX] = [Math.max(left, two.x), Math.min(left + one.shadow.width, two.x + two.shadow.width)]
    const [fromY, toY] = [Math.max(top, two.y), Math.min(top + one.shadow.height, two.y + two.shadow.height)]
    if (fromX >= toX || fromY >= toY) return false
    const apart = two.z - one.z - sz
    const slides: { x: number; y: number; reach: number }[] = []
    for (const { male, female } of joined ?? []) {
      const [peg, hole] = [male, female].map(([id, i]) => inWorld(shapeOf(id).connectors[i], byId.get(id)!))
      const isAlong = Math.abs(dot(peg.dir, axis)) >= 0.999
      // A tire stretches over its hub, either way. Chain links snap together from any side.
      if (peg.kind === 'rim' && (isAlong || peg.lean === 0)) return false
      if (!isAlong) continue
      // Only the opening lets the peg out, or lets the hole's own part away from the peg.
      if (!hole.through && dot(hole.dir, dir) > 0 !== (male[0] === a)) return true
      const reach = (peg.kind === 'pin' ? SLIDES_WITHIN.pin : SLIDES_WITHIN.shaft) / CELL
      slides.push({ x: dot(peg.at, u) / CELL - 0.5, y: dot(peg.at, v) / CELL - 0.5, reach: reach * reach })
    }

    let cells = 0
    for (let y = fromY; y < toY; y++) {
      const rowOne = (y - top) * one.shadow.width - left
      const rowTwo = (y - two.y) * two.shadow.width - two.x
      for (let x = fromX; x < toX; x++) {
        const [lowOne, highOne] = [one.shadow.low[rowOne + x], one.shadow.high[rowOne + x]]
        const [lowTwo, highTwo] = [two.shadow.low[rowTwo + x] + apart, two.shadow.high[rowTwo + x] + apart]
        const isAhead =
          sign > 0
            ? lowOne < highTwo - TOUCHING && highOne + travel > lowTwo
            : highOne > lowTwo + TOUCHING && lowOne - travel < highTwo
        if (!isAhead || slides.some((s) => (x - s.x) ** 2 + (y - s.y) ** 2 < s.reach)) continue
        if (++cells >= FEWEST_CELLS) return true
      }
    }
    return false
  }

  const found = new Map<string, Set<number>>()
  function blockers(id: number, dir: Vec3) {
    const key = `${id} ${keyOf(dir)}`
    const known = found.get(key)
    if (known) return known
    const look = lookAlong(dir)
    const all = new Set([...byId.keys()].filter((other) => other !== id && hits(id, other, dir, Infinity, STAY, look)))
    found.set(key, all)
    return all
  }

  /** The parts `id` is joined to, and the directions those joints let it leave. */
  const neighbours = new Map(parts.map((p) => [p.id, new Set<number>()]))
  const slides = new Map<number, Vec3[]>()
  for (const { male, female } of joints) {
    const { dir } = inWorld(shapeOf(male[0]).connectors[male[1]], byId.get(male[0])!)
    for (const [[id, own], [other]] of [[male, female], [female, male]]) {
      neighbours.get(id)!.add(other)
      const known = slides.get(id) ?? []
      slides.set(id, known)
      const { side, lean } = inWorld(shapeOf(id).connectors[own], byId.get(id)!)
      // Chain links also come off outwards, which is the only way beside a sprocket's teeth.
      for (const way of lean === 0 ? [dir, side] : [dir])
        if (!known.some((d) => Math.abs(dot(d, way)) > 0.999)) known.push(tidy(way), tidy(times(way, -1)))
    }
  }
  // A tire that is stretched around other parts is joined to them, and comes off along its hole.
  for (const [id, { around, axis }] of stretched) {
    slides.set(id, [tidy(axis), tidy(times(axis, -1))])
    for (const [a, b] of around.flatMap((other) => [[id, other], [other, id]])) neighbours.get(a)!.add(b)
  }

  const directions = (id: number) => slides.get(id) ?? SIDES

  /** What was in the way the last time each question was asked. It usually still is, which saves looking at every part again. */
  const lastHit = new Map<string, number>()
  function isAnyHit(question: string, among: Iterable<number>, left: Set<number>, isHit: (b: number) => boolean): boolean {
    const last = lastHit.get(question)
    if (last !== undefined && left.has(last) && isHit(last)) return true
    for (const b of among) {
      if (!isHit(b)) continue
      lastHit.set(question, b)
      return true
    }
    return false
  }

  function travelOf(group: Set<number>, dir: Vec3, left: Set<number>) {
    const span = (id: number) => spanAlong(byId.get(id)!, shapeOf(id), dir)
    const joined = [...group].flatMap((id) => [...neighbours.get(id)!]).filter((n) => left.has(n) && !group.has(n))
    const back = Math.min(...[...group].map((id) => span(id)[0]))
    return CLEARANCE + Math.max(0, ...joined.map((n) => span(n)[1] - back))
  }

  function wayOut(id: number, left: Set<number>): Move | null {
    const ways: Move[] = []
    const tire = stretched.get(id)
    for (const dir of directions(id)) {
      const travel = travelOf(new Set([id]), dir, left)
      const inTheWay = [...blockers(id, dir)].filter((b) => left.has(b))
      if (!inTheWay.length) {
        ways.push({ dir, travel, room: Infinity })
        continue
      }
      // A tire is pulled over whatever it could be stretched around as well.
      // shortcut: each part in its way counts whole from the tire on, also where it is out of reach. Upgrade by leaving out what
      // lies beyond the end of its travel.
      const isStopped = tire
        ? !tire.fits(inTheWay.filter((b) => hits(id, b, dir, travel)).map((b) => byId.get(b)!), dot(dir, tire.axis))
        : isAnyHit(`${id} ${dir}`, inTheWay, left, (b) => hits(id, b, dir, travel))
      if (isStopped) continue
      const moved = times(dir, travel)
      const isWayOn = SIDES.some((side) => {
        if (dot(side, dir) <= -0.999) return false
        const look = lookAlong(side)
        return !isAnyHit(`${id} ${dir} ${side}`, left, left, (b) => b !== id && hits(id, b, side, Infinity, moved, look))
      })
      if (!isWayOn) continue
      let [room, tooFar] = [travel, FURTHEST]
      while (tooFar - room > 1) {
        const middle = (room + tooFar) / 2
        if (inTheWay.some((b) => hits(id, b, dir, middle))) tooFar = middle
        else room = middle
      }
      ways.push({ dir, travel, room })
    }
    // The shortest way, and from above if there is nothing in it.
    return ways.sort((a, b) => Math.round(a.travel - b.travel) || b.dir[1] - a.dir[1])[0] ?? null
  }

  return { joined: neighbours, blockers, directions, travelOf, wayOut }
}
