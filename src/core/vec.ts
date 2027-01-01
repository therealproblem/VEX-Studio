export type Vec3 = [number, number, number]
/** Rotation as a unit quaternion: x, y, z, w. */
export type Quat = [number, number, number, number]

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const add = (a: Vec3, b: Vec3, scale = 1): Vec3 => [a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale]
export const times = (a: Vec3, scale: number): Vec3 => [a[0] * scale, a[1] * scale, a[2] * scale]
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]
export const length = (a: Vec3) => Math.sqrt(dot(a, a))
export const unit = (a: Vec3) => times(a, 1 / length(a))
export const distance = (a: Vec3, b: Vec3) => length(add(a, b, -1))
export const mean = (points: Vec3[]) => times(points.reduce((sum, p) => add(sum, p), [0, 0, 0] as Vec3), 1 / points.length)
/** Removes the part of `p` that runs along `axis`. */
export const flatten = (p: Vec3, axis: Vec3) => add(p, axis, -dot(p, axis))
/** Any direction square to `axis`. The same axis always gives the same answer. */
export const anySide = (axis: Vec3) => unit(flatten(Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], axis))

/** How far around `axis` it is from one direction to another. */
export const angleBetween = (from: Vec3, to: Vec3, axis: Vec3) => Math.atan2(dot(cross(from, to), axis), dot(from, to))

export const NO_TURN: Quat = [0, 0, 0, 1]

/** Rotation that does `second` after `first`, tidied so long editing sessions don't drift. */
export function compose(second: Quat, first: Quat): Quat {
  const [ax, ay, az, aw] = second
  const [bx, by, bz, bw] = first
  const q = [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ]
  const size = Math.hypot(...q)
  return q.map((v) => Math.round((v / size) * 1e9) / 1e9 + 0) as Quat
}

export function rotate(q: Quat, v: Vec3): Vec3 {
  const axis: Vec3 = [q[0], q[1], q[2]]
  const t = times(cross(axis, v), 2)
  return add(add(v, t, q[3]), cross(axis, t))
}

export const turn = (axis: Vec3, radians: number): Quat => [...times(axis, Math.sin(radians / 2)), Math.cos(radians / 2)]

/** Smallest rotation that takes direction `from` to direction `to`. */
export function turnBetween(from: Vec3, to: Vec3): Quat {
  const [axis, cosine] = [cross(from, to), dot(from, to)]
  const sine = length(axis)
  // Not told by the cosine: a rounded quarter turn leaves directions a little short, so it never quite gets to 1.
  if (sine < 1e-5) return cosine > 0 ? NO_TURN : turn(anySide(from), Math.PI)
  return turn(times(axis, 1 / sine), Math.atan2(sine, cosine))
}

/** Rounds to a millionth of a millimetre, so repeated moves don't build up stray digits. */
/** The same angle, at most half a turn either way. Teeth go by a `whole` of their own. */
export const least = (angle: number, whole = 2 * Math.PI) => angle - whole * Math.round(angle / whole)
export const tidy = (v: Vec3) => v.map((n) => Math.round(n * 1e6) / 1e6 + 0) as Vec3

export const inverse = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]]
