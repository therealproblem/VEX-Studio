import type { PlacedPart, Pose } from './project.ts'
import { add, angleBetween, anySide, cross, dot, flatten, length, mean, rotate, times, unit, type Vec3 } from './vec.ts'

/**
 * Teeth on a part. Lengths are millimetres. Teeth `out` of a rim or `in` a ring mesh side by side, and those on a `face`
 * at a right angle. `bevel` ones do that too, but only with each other. A `worm` lies across what it turns, and a `rack` is
 * straight. A `loop` is what a chain or belt goes around.
 */
export interface Teeth {
  kind: 'out' | 'in' | 'face' | 'bevel' | 'worm' | 'rack' | 'loop'
  /** How many go around. */
  count: number
  /** How far from the middle they meet others. */
  radius: number
  /** The middle of the circle on which they meet others. On a rack or worm, a tooth. */
  at: Vec3
  /** What they go around, or for a rack along. */
  axis: Vec3
  /** The way to a tooth. On a rack, the way they point. */
  side: Vec3
  /** From one to the next along the axis of a rack or worm, and how far they go each way. */
  step?: number
  reach?: number
}

/** What each tooth adds to the radius: the usual size, the coarse one of high strength gears, and a fine one. */
const [USUAL, COARSE, FINE] = [24, 16, 34].map((perInch) => 12.7 / perInch)

/** Most have a gap on the side that `anySide` picks. `isTooth` tells of a tooth there. */
function round(count: number, size = USUAL, { isTooth = false, ...more }: Partial<Teeth> & { isTooth?: boolean } = {}): Teeth {
  const axis = more.axis ?? [0, 0, 1]
  const [side, half] = [anySide(axis), isTooth ? 0 : Math.PI / count]
  return { kind: 'out', count, radius: count * size, at: [0, 0, 0], axis, side: add(times(side, Math.cos(half)), cross(axis, side), Math.sin(half)), ...more }
}
/** These also mesh at a right angle, on the side where their teeth get lower. */
const hybrid = (count: number, size = USUAL) => [round(count, size, { kind: 'bevel', at: [0, 0, 3.175] }), round(count, size)]
const rack = (step: number, reach: number, at: Vec3 = [0, 3.175, 0]): Teeth => ({ kind: 'rack', count: 0, radius: 0, at, axis: [1, 0, 0], side: [0, 1, 0], step, reach })
/** Both differentials have a gear at each end. */
const DIFFERENTIAL = [round(36, USUAL, { axis: [1, 0, 0] }), round(24, USUAL, { axis: [1, 0, 0], at: [31.75, 0, 0] })]

/** Every part with teeth, measured in the CAD. Their names don't tell the size of the teeth. */
export const TEETH: Record<string, Teeth[]> = {
  '228-2500-213': [round(12)],
  '228-2500-227': [round(24)],
  '228-2500-214': [round(36, USUAL, { isTooth: true })],
  '228-2500-451': [round(36)],
  '228-2500-228': [round(48)],
  '228-2500-215': [round(60)],
  '228-2500-246': [round(23, 12.7 / 23)], // a crank arm, as large as a gear with 24
  '228-2500-250': hybrid(12),
  '228-2500-251': hybrid(24),
  '228-2500-252': hybrid(36),
  '228-2500-253': hybrid(48),
  '228-2500-254': hybrid(60),
  '228-2500-2180': hybrid(8, COARSE),
  '228-2500-2181': hybrid(16, COARSE),
  '228-2500-2182': hybrid(24, COARSE),
  '228-2500-2191': [round(24, COARSE)],
  '228-2500-461': [round(15, FINE)],
  '228-2500-462': [round(36, FINE)],
  '228-2500-202': [round(36, USUAL, { kind: 'in' })],
  '228-2500-229': [round(48, USUAL, { kind: 'in', at: [0, 0, 3.05] })],
  '228-2500-247': [round(60, USUAL, { kind: 'in' })],
  '228-2500-218': [round(36, USUAL, { kind: 'face', at: [0, 0, -3.175] })], // the crown gear
  '228-2500-244': [round(18, USUAL, { kind: 'bevel', at: [0, 0, -9.525], isTooth: true })], // the bevel gears
  '228-2500-463': [round(12, COARSE, { kind: 'bevel', at: [0, 0, -9.525] })],
  '228-2500-245': DIFFERENTIAL,
  '228-2500-347': DIFFERENTIAL,
  '228-2500-219': [{ kind: 'worm', count: 1, radius: 6.35, at: [0, 0, 9.945], axis: [0, 0, 1], side: [1, 0, 0], step: 3.325, reach: 9 }],
  '228-2500-216': [rack(63.5 / 19, 31.8, [0.509, 11.81, 62.48])], // its teeth go on into those of the next
  '228-2500-1454': [rack(76.2 / 23, 123)],
  '228-2500-1472': [rack(76.2 / 23, 34)],
  '228-2500-1473': [rack(76.2 / 23, 38.15)], // and so do these
}

/** Two sets of teeth that move each other. */
export interface Mesh {
  /** As they are placed, in world space. */
  teeth: [Teeth, Teeth]
  /**
   * Which side of each middle they meet on. For two side by side, whether that is towards the other for the first,
   * and whether it is the same side for the second, so that both turn the same way.
   */
  sides: [number, number]
}

export const placeTeeth = (teeth: Teeth, { position, rotation }: Pose): Teeth => ({
  ...teeth,
  at: add(position, rotate(rotation, teeth.at)),
  axis: rotate(rotation, teeth.axis),
  side: rotate(rotation, teeth.side),
})

const isStraight = ({ step }: Teeth) => step !== undefined
const spacing = ({ radius, count, step }: Teeth) => step ?? (2 * Math.PI * radius) / count

/**
 * How two sets of teeth meet. `off` is how far a tooth of one is from the middle of a gap in the other, in teeth, and a tooth
 * is `step` millimetres. Teeth pass there when an end slides `along`, at its `spot`, or turns: `rate` is how many per radian.
 */
export function meet({ teeth: [a, b], sides }: Mesh) {
  const straight = [a, b].find(isStraight)
  const line = add(b.at, a.at, -1)
  let along: Vec3
  let outs: [Vec3, Vec3]
  let aside = 0
  if (!straight && Math.abs(dot(a.axis, b.axis)) > 0.5) {
    const out = times(unit(flatten(line, a.axis)), sides[0])
    outs = [out, times(out, sides[1])]
    along = cross(a.axis, out)
  } else {
    along = straight?.axis ?? unit(cross(a.axis, b.axis))
    const [one, two] = [a, b].map(({ axis }, i) => times(cross(along, axis), sides[i]))
    outs = a.kind === 'worm' ? [times(two, -1), two] : b.kind === 'worm' ? [one, times(one, -1)] : [one, two]
    aside = straight ? 0 : dot(line, along)
  }
  const spots = [a, b].map((t, i) => add(t.at, outs[i], t.radius))
  const step = spacing(straight ?? a)
  const ends = [a, b].map((teeth, i) => {
    const { count, at, axis, side } = teeth
    const spot = isStraight(teeth) ? spots[1 - i] : at
    const around = isStraight(teeth) ? 1 : Math.sign(dot(cross(axis, outs[i]), along))
    const rate = (around * count) / (2 * Math.PI)
    const phase = rate * angleBetween(side, outs[i], axis) + (isStraight(teeth) ? dot(add(spot, at, -1), axis) / step : 0)
    return { spot, axis, rate, phase }
  })
  // What goes around both wheels comes along when one goes around the other, so that only turns them if they differ.
  const slides = a.kind === 'loop' ? (a.radius - sides[1] * b.radius) / length(flatten(line, a.axis)) : 1
  const off = ends[0].phase - ends[1].phase + aside / step - 0.5
  return { along: times(along, slides), ends, spots, step, off: off - Math.round(off) }
}

/** The line on which two sets of teeth push each other. It passes each axis as far off as makes both turn as their teeth say. */
export function pushOf(mesh: Mesh): { at: Vec3; dir: Vec3 } {
  const { along, ends, spots, step } = meet(mesh)
  const [a, b] = mesh.teeth
  const line = flatten(add(b.at, a.at, -1), a.axis)
  if (a.kind === 'loop') {
    // The strand of a belt touches both wheels.
    const [armA, armB] = ends.map(({ rate }) => rate * step)
    const far = (armA - armB * Math.sign(dot(a.axis, b.axis))) / length(line)
    const out = add(times(unit(line), far), cross(a.axis, unit(line)), Math.sqrt(Math.max(0, 1 - far * far)))
    const dir = cross(a.axis, out)
    return { at: add(add(a.at, out, armA), dir, dot(line, dir) / 2), dir }
  }
  const worm = mesh.teeth.findIndex((t) => t.kind === 'worm')
  if (worm >= 0) {
    // A thread also pushes around.
    const { at, axis } = mesh.teeth[worm]
    const out = flatten(add(spots[worm], at, -1), axis)
    return { at: spots[worm], dir: unit(add(along, cross(axis, unit(out)), (ends[worm].rate * step) / length(out))) }
  }
  if (a.kind === 'rack') return { at: spots[1], dir: along }
  if (b.kind === 'rack') return { at: spots[0], dir: along }
  if (Math.abs(dot(a.axis, b.axis)) < 0.5) return { at: mean(spots), dir: along }
  // Between the middles, in the proportion of their teeth, even if these are a little too far apart.
  const [one, two] = [a, b].map(({ kind, count }) => (kind === 'in' ? -count : count))
  return { at: add(a.at, line, one / (one + two)), dir: along }
}

/** Gears that are this far too close or too far apart still mesh, and so do those this far out of line. */
const PLAY = { apart: 0.8, aside: 4.5 }

/** How two placed sets of teeth mesh, if they do. */
function meshOf(a: Teeth, b: Teeth): Mesh | null {
  const kinds = [a.kind, b.kind]
  if (kinds.includes('loop') || Math.abs(spacing(a) - spacing(b)) > 0.3) return null
  const rim = [a, b].find((t) => t.kind === 'out')
  const level = Math.abs(dot(a.axis, b.axis))
  const straight = [a, b].find(isStraight)
  const isBevel = kinds.includes('bevel')
  if (straight || isBevel || kinds.includes('face')) {
    if (level > 0.001 || (isBevel ? a.kind !== b.kind : !rim)) return null
  } else if (level < 0.999 || !rim) return null

  const inRing: [number, number] = [a.kind === 'in' ? 1 : -1, 1]
  const ways: [number, number][] = level > 0.5 ? [kinds.includes('in') ? inRing : [1, -1]] : [[1, 1], [1, -1], [-1, 1], [-1, -1]]
  for (const sides of ways) {
    const mesh: Mesh = { teeth: [a, b], sides }
    const { along, spots } = meet(mesh)
    if (straight?.kind === 'rack' && dot(cross(along, rim!.axis), straight.side) * sides[a === rim ? 0 : 1] > 0) continue
    let gap = add(spots[1], spots[0], -1)
    if (straight && Math.abs(dot(gap, along)) > straight.reach!) continue
    if (straight) gap = flatten(gap, along)
    if (rim && Math.abs(dot(gap, rim.axis)) > PLAY.aside) continue
    if (length(rim ? flatten(gap, rim.axis) : gap) < PLAY.apart) return mesh
  }
  return null
}

/** Every two parts that mesh, by their ids. */
export function findMeshes(parts: PlacedPart[]): (Mesh & { between: [number, number] })[] {
  const geared = parts.flatMap((p) => (TEETH[p.part] ? [{ id: p.id, own: TEETH[p.part].map((t) => placeTeeth(t, p)) }] : []))
  return geared.flatMap((a, i) =>
    geared.slice(i + 1).flatMap((b) => {
      // Two that also mesh at a right angle do so in more than one way there, which all come to the same.
      const mesh = a.own.flatMap((t) => b.own.map((u) => meshOf(t, u))).find((m) => m)
      return mesh ? [{ ...mesh, between: [a.id, b.id] }] : []
    }),
  )
}
