import { findHoles, findWalls, HALF_PITCH, PIN_HOLE_RADIUS, type Hole, type Mesh, type Wall } from './shape.ts'
import { add, anySide, cross, distance, dot, flatten, length, times, unit, type Vec3 } from './vec.ts'

/**
 * A point where one part can join another.
 * hole takes pin or shaft, socket takes shaft, tire takes rim.
 * Balls and twist lock collars use rim and tire too. So does chain: a link's bar turns inside the eyes of the next link, and both ends fit the gaps of a sprocket.
 */
export interface Connector {
  kind: 'hole' | 'pin' | 'socket' | 'shaft' | 'rim' | 'tire'
  /** Middle of the half-pitch layer it fills, so two joined connectors have the same `at`. */
  at: Vec3
  /** Pins and shafts: towards the tip. Holes and sockets: out of the opening. */
  dir: Vec3
  /** Square to `dir`. On square shafts and sockets it faces one of the flats. */
  side: Vec3
  /** Holes and sockets that are open at both ends. */
  through?: boolean
  /** The last layer before the end of a pin or shaft: the only one that fits a hole with a closed end. */
  tip?: boolean
  /** A hole in a plastic sheet, which is held by a pin's flange. Any layer of the pin fits, but it only goes in from this side. */
  thin?: boolean
  /** Millimetres. Only rims and tires have one, and both must match. */
  size?: number
  /** Chain: how far a link here leans in from straight on, in radians. 0 on the next link, half a tooth in a sprocket's gaps. */
  lean?: number
}

/** Millimetres, all measured from the VEX IQ CAD. */
const BEAM_THICKNESS = 6.1
/** Pin holes start this far below the surface. The pin's flange fills the gap and rests on the hole's rim. */
const HOLE_RECESS = 0.765
const PIN_RIDGE = 2.3
/** From where a pin's straight side ends, just below its tip, back to the middle of the layer it fills. */
const PIN_END_TO_LAYER = 2.264
/** The holes of plastic sheets fit around a pin's flange. The recess in a ball is nearly as wide: 3.23. */
const SHEET = { radius: 3.25, thickest: 0.5 }
const SQUARE = { smallest: 3.1, largest: 3.35 }
/** Shorter square pegs are details on panels and ratchets. */
const SHORTEST_SHAFT = 5

/** Distance to the first triangle hit from `from` along `dir`, or Infinity. */
function firstHit(mesh: Mesh, from: Vec3, dir: Vec3): number {
  let nearest = Infinity
  const corner = (i: number): Vec3 => {
    const v = mesh.indices[i] * 3
    return [mesh.positions[v], mesh.positions[v + 1], mesh.positions[v + 2]]
  }
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const a = corner(i)
    const ab = add(corner(i + 1), a, -1)
    const ac = add(corner(i + 2), a, -1)
    const p = cross(dir, ac)
    const det = dot(ab, p)
    if (Math.abs(det) < 1e-9) continue
    const t = add(from, a, -1)
    const u = dot(t, p) / det
    if (u < 0 || u > 1) continue
    const q = cross(t, ab)
    const v = dot(dir, q) / det
    if (v < 0 || u + v > 1) continue
    const d = dot(ac, q) / det
    if (d > 0 && d < nearest) nearest = d
  }
  return nearest
}

/** Splits a hole into the layers it passes through. Returns nothing if both ends are closed. */
function holeLayers(kind: 'hole' | 'socket', hole: Hole, side: Vec3, mesh: Mesh): Connector[] {
  const directions = [hole.axis, times(hole.axis, -1)]
  const reach = directions.map((dir) => firstHit(mesh, hole.center, dir) - hole.depth / 2)
  // An open end can see out of the part. Failing that, it at least has room for a pin, as inside a U-shaped part.
  let ends = directions.filter((_, i) => reach[i] === Infinity)
  if (!ends.length) ends = directions.filter((_, i) => reach[i] > HALF_PITCH)
  if (!ends.length) return []
  const through = ends.length === 2
  const recess = kind === 'hole' ? HOLE_RECESS : 0
  const span = hole.depth + recess * ends.length
  const layers = Math.max(1, Math.round(span / HALF_PITCH))
  const dir = ends[0]
  // Through holes are centred on their layers. Blind ones start from the open end.
  const outermost = through
    ? ((layers - 1) / 2) * HALF_PITCH
    : hole.depth / 2 + recess - BEAM_THICKNESS / 2
  return Array.from({ length: layers }, (_, i) => ({ kind, at: add(hole.center, dir, outermost - i * HALF_PITCH), dir, side, through }))
}

/** Finds pins by the ridge just below each tip, then steps back from the tip one layer at a time. */
function findPins(walls: Wall[], mesh: Mesh): Connector[] {
  const pins: Connector[] = []
  const pegs = walls.filter((w) => !w.hollow && Math.abs(w.radius - PIN_HOLE_RADIUS) < 0.03)
  const lines: Wall[][] = []
  for (const peg of pegs) {
    const line = lines.find(([w]) => dot(w.axis, peg.axis) > 0.9999 && distance(w.line, peg.line) < 0.05)
    if (line) line.push(peg)
    else lines.push([peg])
  }
  for (const line of lines) {
    const { axis, line: base } = line[0]
    const near: { along: number; out: number }[] = []
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const p: Vec3 = [mesh.positions[i], mesh.positions[i + 1], mesh.positions[i + 2]]
      const out = distance(flatten(p, axis), base)
      if (out < 4) near.push({ along: dot(p, axis), out })
    }
    for (const sign of [1, -1]) {
      const walls = line.map((w) => (sign > 0 ? { from: w.from, to: w.to } : { from: -w.to, to: -w.from }))
      const points = near.map((p) => ({ along: p.along * sign, out: p.out }))
      for (const end of new Set(walls.map((w) => w.to))) {
        const ridge = points.some((p) => p.along > end && p.along < end + 0.3 && Math.abs(p.out - PIN_RIDGE) < 0.02)
        const blocked = points.some((p) => p.out < 2.4 && p.along > end + 0.8 && p.along < end + 2.5)
        if (!ridge || blocked) continue
        for (let at = end - PIN_END_TO_LAYER; ; at -= HALF_PITCH) {
          const straight = walls.some((w) => w.from < at - 0.9 && w.to > at + 0.9)
          const flange = points.some((p) => p.out > 2.5 && p.along > at + 1 && p.along < Math.min(at + HALF_PITCH, end))
          if (!straight || flange) break
          const place = add(base, axis, at * sign)
          const tip = at === end - PIN_END_TO_LAYER
          if (!pins.some((p) => distance(p.at, place) < 0.1))
            pins.push({ kind: 'pin', at: place, dir: times(axis, sign), side: anySide(axis), tip })
        }
      }
    }
  }
  return pins
}

interface Strip {
  normal: Vec3
  middle: Vec3
  points: Vec3[]
}

/** Finds square shafts and square sockets: two pairs of narrow, facing flats around one centre line. */
function findSquares(mesh: Mesh): { hollow: boolean; axis: Vec3; side: Vec3; line: Vec3; from: number; to: number }[] {
  const strips: Strip[] = []
  for (const face of mesh.faces) {
    const ids = [...new Set(mesh.indices.slice(face.first * 3, face.last * 3 + 3))]
    const read = (from: number[], i: number): Vec3 => [from[i * 3], from[i * 3 + 1], from[i * 3 + 2]]
    const normal = read(mesh.normals, ids[0])
    if (ids.some((i) => dot(read(mesh.normals, i), normal) < 0.9999)) continue
    const points = ids.map((i) => read(mesh.positions, i))
    const middle = times(points.reduce<Vec3>((low, p) => low.map((v, k) => Math.min(v, p[k])) as Vec3, [Infinity, Infinity, Infinity]), 0.5)
    const high = times(points.reduce<Vec3>((top, p) => top.map((v, k) => Math.max(v, p[k])) as Vec3, [-Infinity, -Infinity, -Infinity]), 0.5)
    strips.push({ normal, middle: add(middle, high), points })
  }

  const pairs: { a: Strip; b: Strip; hollow: boolean; middle: Vec3 }[] = []
  strips.forEach((a, i) => {
    for (const b of strips.slice(i + 1)) {
      if (dot(a.normal, b.normal) > -0.9999) continue
      const gap = dot(add(b.middle, a.middle, -1), a.normal)
      if (Math.abs(gap) < SQUARE.smallest || Math.abs(gap) > SQUARE.largest) continue
      pairs.push({ a, b, hollow: gap > 0, middle: times(add(a.middle, b.middle), 0.5) })
    }
  })

  const squares: ReturnType<typeof findSquares> = []
  pairs.forEach((p, i) => {
    for (const q of pairs.slice(i + 1)) {
      if (p.hollow !== q.hollow || Math.abs(dot(p.a.normal, q.a.normal)) > 1e-3) continue
      const axis = unit(cross(p.a.normal, q.a.normal))
      if (length(flatten(add(p.middle, q.middle, -1), axis)) > 0.05) continue
      const all = [p.a, p.b, q.a, q.b]
      const reach = (strip: Strip, dir: Vec3) => {
        const along = strip.points.map((v) => dot(v, dir))
        return [Math.min(...along), Math.max(...along)]
      }
      const isNarrow = all.every((s) => {
        const [low, high] = reach(s, cross(s.normal, axis))
        return high - low < SQUARE.largest
      })
      const spans = all.map((s) => reach(s, axis))
      const from = Math.max(...spans.map(([low]) => low))
      const to = Math.min(...spans.map(([, high]) => high))
      if (!isNarrow || to - from < 1) continue
      squares.push({ hollow: p.hollow, axis, side: p.a.normal, line: flatten(p.middle, axis), from, to })
    }
  })
  return squares
}

/** CAD can draw one socket as several stretches that overlap. */
function mergeSockets(squares: ReturnType<typeof findSquares>) {
  const merged: typeof squares = []
  for (const s of squares.filter((s) => s.hollow).sort((a, b) => b.to - b.from - (a.to - a.from))) {
    const overlaps = merged.some((m) => {
      const [from, to] = dot(m.axis, s.axis) > 0 ? [s.from, s.to] : [-s.to, -s.from]
      return Math.abs(dot(m.axis, s.axis)) > 0.9999 && distance(m.line, s.line) < 0.05 && from < m.to && to > m.from
    })
    if (!overlaps) merged.push(s)
  }
  return merged
}

function shaftLayers(squares: ReturnType<typeof findSquares>): Connector[] {
  const bars = squares.filter((s) => !s.hollow)
  const connectors: Connector[] = []
  while (bars.length) {
    const first = bars.shift()!
    const same = bars.filter((b) => Math.abs(dot(b.axis, first.axis)) > 0.9999 && distance(b.line, first.line) < 0.05)
    for (const b of same) bars.splice(bars.indexOf(b), 1)
    if ([first, ...same].every((b) => b.to - b.from < SHORTEST_SHAFT)) continue
    const ends = [first, ...same].flatMap((b) => (dot(b.axis, first.axis) > 0 ? [b.from, b.to] : [-b.to, -b.from]))
    const [from, to] = [Math.min(...ends), Math.max(...ends)]
    const layers = Math.max(1, Math.round((to - from) / HALF_PITCH))
    for (let i = 0; i < layers; i++) {
      const at = add(first.line, first.axis, (from + to) / 2 + (i - (layers - 1) / 2) * HALF_PITCH)
      const dir = i === 0 ? times(first.axis, -1) : first.axis
      connectors.push({ kind: 'shaft', at, dir, side: first.side, tip: i === 0 || i === layers - 1 })
    }
  }
  return connectors
}

/** Finds every place on one body where another VEX IQ part can join it. `mesh` is the whole part. */
export function findConnectors(body: Mesh, mesh: Mesh): Connector[] {
  const walls = findWalls(body)
  const round = findHoles(walls).flatMap((hole) => {
    if (Math.abs(hole.radius - PIN_HOLE_RADIUS) < 0.03) return holeLayers('hole', hole, anySide(hole.axis), mesh)
    // The sheet lies between two layers, so the layers on both sides of it are where a pin can be.
    if (Math.abs(hole.radius - SHEET.radius) < 0.01 && hole.depth < SHEET.thickest)
      return [1, -1].map((way): Connector => ({ kind: 'hole', at: add(hole.center, hole.axis, (way * HALF_PITCH) / 2), dir: times(hole.axis, -way), side: anySide(hole.axis), thin: true }))
    // Rubber collars grip a square shaft with a slightly smaller round hole.
    if (hole.radius > 1.5 && hole.radius < 1.7) return holeLayers('socket', hole, anySide(hole.axis), mesh)
    return []
  })
  const squares = findSquares(body)
  const sockets = mergeSockets(squares)
    .flatMap((s) => {
      const hole = { center: add(s.line, s.axis, (s.from + s.to) / 2), axis: s.axis, radius: 0, depth: s.to - s.from }
      // Motor rotors are drawn at a random angle but turn freely, so treat a tilted socket as straight.
      const side = s.side.some((v) => Math.abs(v) > 0.9999) ? s.side : anySide(s.axis)
      return holeLayers('socket', hole, side, mesh)
    })
  return [...round, ...sockets, ...findPins(walls, body), ...shaftLayers(squares)]
}

/** Moves each socket onto the layer of the pin holes around it, so a shaft lines up with everything pinned beside it. */
export function alignSockets(connectors: Connector[]): Connector[] {
  return connectors.map((c) => {
    if (c.kind !== 'socket') return c
    const shifts = connectors
      .filter((h) => h.kind === 'hole' && Math.abs(dot(h.dir, c.dir)) > 0.9999)
      .map((h) => dot(add(h.at, c.at, -1), c.dir))
      .filter((d) => Math.abs(d) < 0.3)
    return shifts.length ? { ...c, at: add(c.at, c.dir, shifts[0]) } : c
  })
}

/**
 * Furthest any pin hole sits from the half-pitch grid, or null if there are no two to compare.
 * VEX IQ pin holes are one pitch apart, with extra holes halfway between.
 */
export function gridError(connectors: Connector[]): number | null {
  const holes = connectors.filter((c) => c.kind === 'hole')
  const errors = holes.flatMap((a) => {
    const first = holes.find((b) => Math.abs(dot(a.dir, b.dir)) > 0.9999)!
    if (first === a) return []
    return flatten(add(a.at, first.at, -1), a.dir).map((d) => Math.abs(d - Math.round(d / HALF_PITCH) * HALF_PITCH))
  })
  return errors.length ? Math.max(...errors) : null
}
