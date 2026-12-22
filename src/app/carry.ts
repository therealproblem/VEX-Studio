import type { Connector } from '../core/connectors.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Pose } from '../core/project.ts'
import { HALF_PITCH } from '../core/shape.ts'
import { canJoin, findJoints, follow, inWorld, join } from '../core/snap.ts'
import { add, compose, distance, dot, inverse, rotate, type Quat, type Vec3 } from '../core/vec.ts'
import type { View } from './view.ts'

/** Pixels between the pointer and a snap point. */
export const SNAP_DISTANCE = 28
/** The same for points hidden behind a part, such as pins poking out of the back of a beam. */
export const HIDDEN_SNAP_DISTANCE = 10
/** Checking whether a point is hidden is slow, and zoomed out there can be hundreds near the pointer. */
const SIGHT_CHECKS = 5

/** Parts being held by the pointer. One of them leads: it does the snapping and the rest follow. */
export interface Carry {
  kind: 'new' | 'copy' | 'move'
  parts: PlacedPart[]
  lead: PlacedPart
  /** Where the pointer took hold, for parts that were already in the model. */
  grabbed: Vec3 | null
  /** How the lead part is turned while it isn't snapped to anything. */
  rotation: Quat
  spin: number
  flip: boolean
  /** Which of the lead's fitting snap points to use. Tab steps through them. */
  grip: number
  /** The lead's snap points that aren't already joined to another held part. */
  own: Connector[]
  /** Free snap points on the rest of the model that the lead fits. */
  targets: Connector[]
  pose: Pose
  snappedAt: Vec3 | null
}

export function startCarry(
  kind: Carry['kind'],
  parts: PlacedPart[],
  lead: PlacedPart,
  grabbed: Vec3 | null,
  model: PlacedPart[],
  library: Map<string, Part>,
): Carry {
  const held = new Set(parts.map((p) => p.id))
  const free = (among: PlacedPart[]) => {
    const used = new Set(findJoints(among, library).flatMap((j) => [j.male.join(), j.female.join()]))
    return (p: PlacedPart) => (library.get(p.part)?.connectors ?? []).filter((_, i) => !used.has([p.id, i].join()))
  }
  const rest = model.filter((p) => !held.has(p.id))
  const freeInModel = free(rest)
  const own = free(parts)(lead)
  return {
    kind,
    parts,
    lead,
    grabbed,
    rotation: lead.rotation,
    spin: 0,
    flip: false,
    grip: 0,
    own,
    targets: rest.flatMap((p) => freeInModel(p).filter((c) => own.some((o) => canJoin(o, c))).map((c) => inWorld(c, p))),
    pose: lead,
    snappedAt: null,
  }
}

/** The lead's snap points that fit `target`, best guess first. */
function fitting(carry: Carry, target: Connector): Connector[] {
  const held = carry.grabbed && rotate(inverse(carry.lead.rotation), add(carry.grabbed, carry.lead.position, -1))
  // A wheel goes on a shaft by its square socket, even though a shaft also fits its round pin holes.
  const guess = (c: Connector) => (c.kind === 'socket' ? 0 : 1000) + (held ? distance(c.at, held) : 0)
  return carry.own.filter((c) => canJoin(c, target)).sort((a, b) => guess(a) - guess(b))
}

/** How far inside its own part the middle of a snap point can be, in mm. */
const INSIDE = { hole: 0.6, socket: 0.6, pin: 2.6, shaft: 2.6, rim: 25, tire: 25 }

/** The free snap point the user is pointing at, if any. */
function findTarget(carry: Carry, view: View, x: number, y: number): Connector | undefined {
  const near = carry.targets.flatMap((target) => {
    let spot = target.at
    if (target.kind === 'hole' || target.kind === 'socket') {
      // People point at the opening they can see, not at the middle of the hole.
      const towards = -dot(target.dir, view.lookFrom(target.at))
      if (towards < 0 && !target.through) return [] // a closed hole seen from behind
      spot = add(target.at, target.dir, (Math.sign(towards) * HALF_PITCH) / 2)
    }
    const { x: left, y: top, depth, visible } = view.project(spot)
    const off = Math.hypot(left - x, top - y)
    // Depth only settles near ties, such as two beams with their holes lined up.
    return visible && off < SNAP_DISTANCE ? [{ target, spot, off, score: off + depth * 0.3 }] : []
  })
  near.sort((a, b) => a.score - b.score)
  const held = new Set(carry.parts.map((p) => p.id))
  const seen = near.slice(0, SIGHT_CHECKS).find(({ target, spot }) => view.canSee(spot, INSIDE[target.kind], held))
  return (seen ?? near.find((n) => n.off < HIDDEN_SNAP_DISTANCE))?.target
}

/** Works out where the held parts go for a pointer position on the canvas. */
export function aimCarry(carry: Carry, view: View, library: Map<string, Part>, x: number, y: number) {
  const target = findTarget(carry, view, x, y)
  if (target) {
    const fits = fitting(carry, target)
    const grip = fits[((carry.grip % fits.length) + fits.length) % fits.length]
    const options = { view: view.lookFrom(target.at), flip: carry.flip, spin: carry.spin }
    carry.pose = join(grip, { position: [0, 0, 0], rotation: carry.rotation }, target, options)
    carry.snappedAt = target.at
    return
  }

  carry.snappedAt = null
  const shape = library.get(carry.lead.part)!
  const level = carry.kind === 'new' ? 0 : (carry.grabbed ?? carry.lead.position)[1]
  const at = view.onLevel(x, y, level)
  if (!at) return
  const snap = (v: number) => Math.round(v / HALF_PITCH) * HALF_PITCH
  if (carry.grabbed) {
    const moved = add(at, carry.grabbed, -1)
    carry.pose = { rotation: carry.rotation, position: add(carry.lead.position, [snap(moved[0]), 0, snap(moved[2])]) }
    return
  }
  // Put a snap point on the grid, not the part's own origin, so separate parts on the floor line up.
  const grip = rotate(carry.rotation, carry.own[0]?.at ?? [0, 0, 0])
  const height = carry.kind === 'new' ? -lowest(shape, carry.rotation) : carry.lead.position[1]
  carry.pose = { rotation: carry.rotation, position: [snap(at[0]) - grip[0], height, snap(at[2]) - grip[2]] }
}

function lowest(shape: Part, rotation: Quat): number {
  const [low, high] = shape.box
  const heights = [low[0], high[0]].flatMap((x) =>
    [low[1], high[1]].flatMap((y) => [low[2], high[2]].map((z) => rotate(rotation, [x, y, z])[1])),
  )
  return Math.min(...heights)
}

export const carriedParts = (carry: Carry): PlacedPart[] => carry.parts.map((p) => follow(p, carry.lead, carry.pose))

/** Turns held parts. Snapped parts turn around their joint instead of the axis given. */
export function turnCarry(carry: Carry, by: Quat, radians: number) {
  if (carry.snappedAt) carry.spin += radians
  else carry.rotation = compose(by, carry.rotation)
}
