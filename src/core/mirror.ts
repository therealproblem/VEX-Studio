import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { add, compose, cross, distance, dot, length, mean, rotate, tidy, type Vec3 } from './vec.ts'

/** Parts that come as a left and a right version, by the lower of their two numbers. The other is always the next one. */
const SIDED = [285, 371, 391, 400, 406, 408, 412, 1254, 1727, 2012, 2021, 2120, 2124, 2134]
const OTHER_SIDE = new Map(SIDED.flatMap((n) => [[n, n + 1], [n + 1, n]]).map(([own, other]) => [`228-2500-${own}`, `228-2500-${other}`]))
/** The part that takes this one's place on the other side of a robot. For most that is the same one. */
export const otherSide = (part: string) => OTHER_SIDE.get(part) ?? part

const HALF = Math.SQRT1_2
/**
 * Where to look for a mirror in a part: along its own axes, or halfway between two of them, as in a corner connector.
 * shortcut: a part that only looks the same at another angle, as the 60 degree half tube does, is left out. Upgrade: add its axis.
 */
const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [HALF, HALF, 0], [HALF, -HALF, 0], [HALF, 0, HALF], [HALF, 0, -HALF], [0, HALF, HALF], [0, HALF, -HALF]]

/** How many points of the surface to compare. */
const POINTS = 1000
/** They may be this far off, in mm. */
const NEAR = 1
/** Small details may differ more, such as a tire's tread. The screen and buttons of the Robot Brain are more than that. */
const DETAILS = 0.03

/** The image of a point or direction in a mirror at the origin, square to `axis`. */
export const flip = (v: Vec3, axis: Vec3) => add(v, axis, -2 * dot(v, axis))

/** A corner of each triangle, the way from there to the other two, and a direction square to it as long as twice its area. */
const trianglesOf = ({ positions, indices }: Part) => {
  const corner = (i: number): Vec3 => [positions[indices[i] * 3], positions[indices[i] * 3 + 1], positions[indices[i] * 3 + 2]]
  return Array.from({ length: indices.length / 3 }, (_, i) => {
    const a = corner(i * 3)
    const [ab, ac] = [add(corner(i * 3 + 1), a, -1), add(corner(i * 3 + 2), a, -1)]
    return { a, ab, ac, out: cross(ab, ac) }
  })
}
type Triangles = ReturnType<typeof trianglesOf>

/** Points spread evenly over a surface, the same ones each time. */
function pointsOn(triangles: Triangles): Vec3[] {
  const area = triangles.reduce((sum, { out }) => sum + length(out), 0)
  const points: Vec3[] = []
  let due = 0
  for (const { a, ab, ac, out } of triangles)
    for (due += (length(out) / area) * POINTS; due > 0; due--) {
      const [u, v] = [0.7549, 0.5698].map((step) => (points.length * step) % 1)
      points.push(u + v > 1 ? add(add(a, ab, 1 - u), ac, 1 - v) : add(add(a, ab, u), ac, v))
    }
  return points
}

/** Whether all but a few of the points lie on the surface. */
function areOn(points: Vec3[], triangles: Triangles): boolean {
  const slices = Map.groupBy(points, ([x]) => Math.floor(x / NEAR)) // so that each triangle only has to look at those around it
  let left = points.length
  for (const { a, ab, ac, out } of triangles) {
    const [size, level] = [dot(out, out), dot(a, out)]
    const [from, to] = [Math.min(0, ab[0], ac[0]), Math.max(0, ab[0], ac[0])].map((x) => Math.floor((a[0] + x) / NEAR))
    for (let i = from - 1; i <= to + 1; i++) {
      const slice = slices.get(i)
      const rest = slice?.filter((p) => {
        if ((dot(p, out) - level) ** 2 >= size * NEAR ** 2) return true
        const at = add(p, a, -1)
        const [u, v] = [dot(cross(at, ac), out), dot(cross(ab, at), out)]
        return u < 0 || v < 0 || u + v > size
      })
      if (!rest || rest.length === slice!.length) continue
      left -= slice!.length - rest.length
      slices.set(i, rest)
    }
  }
  return left < points.length * DETAILS
}

const known = new WeakMap<Part, Vec3 | undefined>()
/** The axis along which a mirror through the middle of `part` shows `twin`, if there is one. */
function axisOf(part: Part, twin: Part): Vec3 | undefined {
  if (known.has(part)) return known.get(part)
  const [from, to] = [mean(part.box), mean(twin.box)]
  const triangles = trianglesOf(twin)
  const points = pointsOn(part === twin ? triangles : trianglesOf(part))
  const axis = AXES.find((axis) => {
    const image = (at: Vec3) => add(to, flip(add(at, from, -1), axis))
    const joinsAlike = part.connectors.every((c) => {
      const [at, dir] = [image(c.at), flip(c.dir, axis)]
      return twin.connectors.some((o) => o.kind === c.kind && distance(o.at, at) < 0.1 && Math.abs(dot(o.dir, dir)) > 0.999)
    })
    return joinsAlike && areOn(points.map(image), triangles)
  })
  known.set(part, axis)
  return axis
}

/** What parts look like in a mirror square to `across`. Those that no real part is the image of are `odd`. */
export function mirror(parts: PlacedPart[], across: Vec3, library: Map<string, Part>): { mirrored: PlacedPart[]; odd: PlacedPart[] } {
  const odd: PlacedPart[] = []
  const mirrored = parts.flatMap((p) => {
    const [part, twin] = [p.part, otherSide(p.part)].map((id) => library.get(id))
    const own = part && twin && axisOf(part, twin)
    if (!own) return odd.push(p), []
    // Two mirrors in a row make a turn by twice the angle between them. The first is the part's own, which only swaps it for its twin.
    const axis = rotate(p.rotation, own)
    const rotation = compose([...cross(axis, across), dot(axis, across)], p.rotation)
    const middle = flip(add(p.position, rotate(p.rotation, mean(part.box))), across)
    return [{ ...p, part: twin.id, rotation, position: tidy(add(middle, rotate(rotation, mean(twin.box)), -1)) }]
  })
  return { mirrored, odd }
}
