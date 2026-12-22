export type Vec3 = [number, number, number]

export interface Mesh {
  positions: number[]
  /** Point outwards, but only to within a degree or so. Positions are exact. */
  normals: number[]
  indices: number[]
  /** One entry per CAD surface: its first and last triangle, inclusive. */
  faces: { first: number; last: number }[]
}

export interface Hole {
  center: Vec3
  axis: Vec3
  radius: number
  depth: number
}

/** Millimetres between neighbouring holes, measured from the VEX IQ CAD. */
export const PITCH = 12.7
/** Also the distance between stacked beams: they are 6.10 mm thick and pin flanges hold them 0.25 mm apart. */
export const HALF_PITCH = PITCH / 2
/** Every VEX IQ hole that takes a pin is 4.20 mm wide. */
export const PIN_HOLE_RADIUS = 2.1

/** Millimetres. Absorbs rounding and the small error in the axis read from the normals. */
const TOLERANCE = 0.03
const BINS = 36

interface Wall {
  axis: Vec3
  /** Point on the axis line closest to the origin. */
  line: Vec3
  radius: number
  from: number
  to: number
  /** Which 10° slices around the axis have material. */
  covered: boolean[]
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const add = (a: Vec3, b: Vec3, scale = 1): Vec3 => [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale]
const times = (a: Vec3, scale: number): Vec3 => [a[0] * scale, a[1] * scale, a[2] * scale]
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
const length = (a: Vec3) => Math.sqrt(dot(a, a))
const distance = (a: Vec3, b: Vec3) => length(add(a, b, -1))
const mean = (points: Vec3[]) => times(points.reduce((sum, p) => add(sum, p), [0, 0, 0]), 1 / points.length)
const flatten = (p: Vec3, axis: Vec3) => add(p, axis, -dot(p, axis))

/** Reads a CAD surface as the inside wall of a cylinder, or null if it is any other shape. */
function holeWall(mesh: Mesh, face: { first: number; last: number }): Wall | null {
  const corners = mesh.indices.slice(face.first * 3, (face.last + 1) * 3)
  const at = (values: number[], i: number): Vec3 => [values[i * 3], values[i * 3 + 1], values[i * 3 + 2]]
  const points = corners.map((i) => at(mesh.positions, i))
  const normals = corners.map((i) => at(mesh.normals, i))
  if (!points.length) return null

  // Every normal of a cylinder is square to its axis, so the two most different ones give the axis.
  let axis: Vec3 = [0, 0, 0]
  for (const n of normals) {
    const candidate = cross(normals[0], n)
    if (length(candidate) > length(axis)) axis = candidate
  }
  if (length(axis) < 0.05) return null // flat
  axis = times(axis, 1 / length(axis))
  // Holes line up with the part, so within 0.8° of straight means straight. This removes the normals' error.
  if (axis.some((v) => Math.abs(v) > 0.9999)) axis = axis.map(Math.round) as Vec3
  // Opposite axes describe the same hole: pick one so its walls can be matched up.
  if (axis.find((v) => Math.abs(v) > 1e-2)! < 0) axis = times(axis, -1)
  if (normals.some((n) => Math.abs(dot(n, axis)) > 0.02)) return null

  // Directions u and v depend only on the axis, so walls of one hole share the same angles.
  const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]
  const u = times(flatten(helper, axis), 1 / length(flatten(helper, axis)))
  const v = cross(axis, u)

  // Least-squares circle through the points, looking down the axis.
  const middle = mean(points)
  const flat = points.map((p) => add(p, middle, -1)).map((p) => [dot(p, u), dot(p, v)])
  let [xx, xy, yy, xr, yr, rr] = [0, 0, 0, 0, 0, 0]
  for (const [x, y] of flat) {
    const r = x * x + y * y
    xx += x * x
    xy += x * y
    yy += y * y
    xr += (x * r) / 2
    yr += (y * r) / 2
    rr += r
  }
  const determinant = xx * yy - xy * xy
  const cx = (xr * yy - yr * xy) / determinant
  const cy = (yr * xx - xr * xy) / determinant
  const radius = Math.sqrt(rr / flat.length + cx * cx + cy * cy)
  const spokes = flat.map(([x, y]) => [x - cx, y - cy])
  if (!spokes.every(([x, y]) => Math.abs(Math.hypot(x, y) - radius) < TOLERANCE)) return null
  // A hole's normals point at its axis. A peg's point away.
  if (spokes.some(([x, y], i) => x * dot(normals[i], u) + y * dot(normals[i], v) > 0)) return null

  const angles = spokes.map(([x, y]) => Math.atan2(y, x))
  const covered = Array<boolean>(BINS).fill(false)
  for (let i = 0; i < angles.length; i += 3) {
    const offsets = [0, 1, 2].map((k) => {
      const d = angles[i + k] - angles[i]
      return d - 2 * Math.PI * Math.round(d / (2 * Math.PI))
    })
    const slice = (offset: number) => Math.floor(((angles[i] + offset) / (2 * Math.PI)) * BINS)
    for (let b = slice(Math.min(...offsets)); b <= slice(Math.max(...offsets)); b++) covered[(b + 2 * BINS) % BINS] = true
  }

  const along = points.map((p) => dot(p, axis))
  const line = flatten(add(add(middle, u, cx), v, cy), axis)
  return { axis, line, radius, from: Math.min(...along), to: Math.max(...along), covered }
}

const sameHole = (a: Wall, b: Wall) =>
  dot(a.axis, b.axis) > 0.9999 &&
  distance(a.line, b.line) < TOLERANCE &&
  Math.abs(a.radius - b.radius) < TOLERANCE &&
  a.from < b.to + TOLERANCE &&
  b.from < a.to + TOLERANCE

/** Finds round holes. CAD often splits one hole into two half walls, so touching walls are joined first. */
export function findHoles(mesh: Mesh): Hole[] {
  let holes: Wall[] = []
  for (const face of mesh.faces) {
    const wall = holeWall(mesh, face)
    if (!wall) continue
    const touching = holes.filter((h) => sameHole(h, wall))
    holes = holes.filter((h) => !touching.includes(h))
    holes.push(
      touching.reduce(
        (a, b) => ({
          ...a,
          from: Math.min(a.from, b.from),
          to: Math.max(a.to, b.to),
          covered: a.covered.map((c, i) => c || b.covered[i]),
        }),
        wall,
      ),
    )
  }
  // A wall that doesn't go all the way round is a rounded inside corner, not a hole.
  return holes
    .filter((h) => h.covered.every(Boolean))
    .map((h) => ({
      center: add(h.line, h.axis, (h.from + h.to) / 2),
      axis: h.axis,
      radius: h.radius,
      depth: h.to - h.from,
    }))
}

/**
 * Furthest any pin hole sits from the half-pitch grid, or null if there are no two to compare.
 * VEX IQ pin holes are one pitch apart, with extra holes halfway between.
 */
export function gridError(holes: Hole[]): number | null {
  const pinHoles = holes.filter((h) => Math.abs(h.radius - PIN_HOLE_RADIUS) < TOLERANCE)
  const errors = pinHoles.flatMap((a) => {
    const first = pinHoles.find((b) => dot(a.axis, b.axis) > 0.9999)!
    if (first === a) return []
    return flatten(add(a.center, first.center, -1), a.axis).map((d) => Math.abs(d - Math.round(d / HALF_PITCH) * HALF_PITCH))
  })
  return errors.length ? Math.max(...errors) : null
}
