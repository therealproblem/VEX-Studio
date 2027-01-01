import type { Connector } from '../core/connectors.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Pose } from '../core/project.ts'
import { HALF_PITCH } from '../core/shape.ts'
import { canJoin, findJoints, follow, inLine, inWorld, join, joinedTo, rowEnds, swing, turnToMeet, type Joint } from '../core/snap.ts'
import { add, compose, distance, dot, inverse, mean, rotate, tidy, times, turn, type Quat, type Vec3 } from '../core/vec.ts'
import type { View } from './view.ts'

/** Pixels between the pointer and a snap point. */
export const SNAP_DISTANCE = 28
/** The same for points hidden behind a part, such as pins poking out of the back of a beam. */
export const HIDDEN_SNAP_DISTANCE = 10
/** Checking whether a point is hidden is slow, and zoomed out there can be hundreds near the pointer. */
const SIGHT_CHECKS = 5
/** Parts one drag can lay in a row. Towards the horizon, a few pixels are metres. */
const LONGEST_ROW = 200

type Target = Connector & { on: number }

/** Parts being held by the pointer. One of them leads: it does the snapping and the rest follow. */
export interface Carry {
  kind: 'new' | 'copy' | 'mirror' | 'move'
  parts: PlacedPart[]
  lead: PlacedPart
  /** Where the pointer took hold, for parts that were already in the model. Of a mirrored piece, a spot that was joined to the rest. */
  grabbed: Vec3 | null
  /** How the lead part is turned while it isn't snapped to anything. */
  rotation: Quat
  spin: number
  /** Extra turn around the joint that brings more of the lead's snap points onto free ones, and the snapped pose it was worked out for. */
  swing: number
  swungFor: string
  /** The same for chain in a sprocket's gap. It isn't kept for the next link, which usually bends around again. */
  gapSpin: number
  flip: boolean
  /** Which of the lead's fitting snap points to use. Tab steps through them. */
  grip: number
  /** The lead's snap points that aren't already joined to another held part. */
  own: Connector[]
  /** Free snap points on the rest of the model that the lead fits, and the part each is on. */
  targets: Target[]
  /** The rest of the model, and what is joined in it. */
  rest: PlacedPart[]
  joints: Joint[]
  /** Parts of the rest that turn to meet the lead where it is now, already turned. */
  turned: PlacedPart[]
  pose: Pose
  snappedAt: Vec3 | null
  /** How far the lead leans in at the sprocket gap it is snapped to. 0 anywhere else. */
  lean: number
  /** How many gaps a drag has gone around the sprocket. Below 0 is the other way than the lead first pointed. */
  wound: number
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
  const free = (joints: Joint[]) => {
    const used = new Set(joints.flatMap((j) => [j.male.join(), j.female.join()]))
    return (p: PlacedPart) => (library.get(p.part)?.connectors ?? []).filter((_, i) => !used.has([p.id, i].join()))
  }
  const rest = model.filter((p) => !held.has(p.id))
  const joints = findJoints(rest, library)
  const freeInModel = free(joints)
  const own = free(findJoints(parts, library))(lead)
  return {
    kind,
    parts,
    lead,
    grabbed,
    rotation: lead.rotation,
    spin: 0,
    swing: 0,
    swungFor: '',
    gapSpin: 0,
    flip: false,
    grip: 0,
    own,
    targets: rest.flatMap((p) => freeInModel(p).filter((c) => own.some((o) => canJoin(o, c))).map((c) => ({ ...inWorld(c, p), on: p.id }))),
    rest,
    joints,
    turned: [],
    pose: lead,
    snappedAt: null,
    lean: 0,
    wound: 0,
  }
}

/** The lead's snap points that fit `target`, best guess first. */
function fitting(carry: Carry, target: Connector): Connector[] {
  const held = carry.grabbed && rotate(inverse(carry.lead.rotation), add(carry.grabbed, carry.lead.position, -1))
  // A wheel goes on a shaft by its square socket, even though a shaft also fits its round pin holes.
  const guess = (c: Connector) => (c.kind === 'socket' ? 0 : 1000) + (held ? distance(c.at, held) : 0)
  return carry.own.filter((c) => canJoin(c, target)).sort((a, b) => guess(a) - guess(b))
}

/**
 * The piece `target` is on, if it may turn to meet the held parts. Only a dragged part stands how the user wants it: a
 * new one turns itself. So does whatever is dragged to a bigger piece. Pins don't count, so a loose one always turns.
 */
function turnable(carry: Carry, target: Target, library: Map<string, Part>): PlacedPart[] {
  if (carry.kind !== 'move') return []
  const ids = joinedTo([target.on], carry.joints)
  const piece = carry.rest.filter((p) => ids.has(p.id))
  const size = (parts: PlacedPart[]) => parts.filter((p) => library.get(p.part)?.connectors.some((c) => c.kind !== 'pin')).length
  return size(piece) <= size(carry.parts) ? piece : []
}

/** How far inside its own part the middle of a snap point can be, in mm. */
const INSIDE = { hole: 0.6, socket: 0.6, pin: 2.6, shaft: 2.6, rim: 25, tire: 25 }

/** The free snap point the user is pointing at, if any. */
function findTarget(carry: Carry, view: View, x: number, y: number): Target | undefined {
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
    // At a hinge that is on a sprocket, the gap wins, so the next link bends around too.
    return visible && off < SNAP_DISTANCE ? [{ target, spot, off, score: off + depth * 0.3 - (target.lean ? 1 : 0) }] : []
  })
  near.sort((a, b) => a.score - b.score)
  const held = new Set(carry.parts.map((p) => p.id))
  const seen = near.slice(0, SIGHT_CHECKS).find(({ target, spot }) => view.canSee(spot, INSIDE[target.kind], held))
  return (seen ?? near.find((n) => n.off < HIDDEN_SNAP_DISTANCE))?.target
}

/** Works out where the held parts go for a pointer position on the canvas. */
export function aimCarry(carry: Carry, view: View, library: Map<string, Part>, x: number, y: number) {
  const target = findTarget(carry, view, x, y)
  carry.turned = []
  carry.wound = 0
  if (target) {
    const held: Pose = { position: [0, 0, 0], rotation: carry.rotation }
    const isStraight = (c: Connector) => inLine(inWorld(c, held), target)
    const piece = turnable(carry, target, library)
    const fits = fitting(carry, target)
    if (piece.length) fits.sort((a, b) => Number(isStraight(b)) - Number(isStraight(a))) // first those that need no turning
    const grip = fits[((carry.grip % fits.length) + fits.length) % fits.length]
    carry.lean = target.lean || grip.lean || 0
    // A mirrored piece already points the way it should. Only a square hole may change that.
    const asIs = carry.kind === 'mirror' && grip.kind !== 'socket' && target.kind !== 'socket'
    const options = { view: asIs ? undefined : view.lookFrom(target.at), flip: carry.flip, spin: carry.lean ? carry.gapSpin : carry.spin }
    if (piece.length && !isStraight(grip)) {
      carry.pose = { ...held, position: tidy(add(target.at, rotate(held.rotation, grip.at), -1)) }
      carry.turned = turnToMeet(piece, target, inWorld(grip, carry.pose), options)
    } else {
      // Arriving at a joint, the part swings around it once, to where its other snap points join too. From there the keys turn it.
      const arrival = JSON.stringify(join(grip, held, target, { ...options, spin: 0 }))
      if (arrival !== carry.swungFor) {
        const pose = join(grip, held, target, options)
        // Chain bends the way it is told, and a mirrored piece stays as it is.
        carry.swing = (target.lean ?? grip.lean) !== undefined || asIs ? 0 : swing(inWorld(grip, pose), carry.own.map((c) => inWorld(c, pose)), carry.targets)
        carry.swungFor = arrival
      }
      carry.pose = join(grip, held, target, { ...options, spin: options.spin + carry.swing })
    }
    carry.snappedAt = target.at
    return
  }

  carry.snappedAt = null
  carry.lean = 0
  const shape = library.get(carry.lead.part)!
  const level = carry.kind === 'new' ? 0 : (carry.grabbed ?? carry.lead.position)[1]
  const onLevel = view.onLevel(x, y, level)
  const front = inFront(carry, view, shape, onLevel, x, y)
  const at = front ?? onLevel
  const snap = (v: number) => Math.round(v / HALF_PITCH) * HALF_PITCH
  const rise = (height: number) => Math.max(0, snap(height)) // never sinks into the floor
  if (carry.grabbed) {
    const moved = add(at, carry.grabbed, -1)
    carry.pose = { rotation: carry.rotation, position: add(carry.lead.position, [snap(moved[0]), rise(moved[1]), snap(moved[2])]) }
    return
  }
  // Put a snap point on the grid, not the part's own origin, so separate parts on the floor line up.
  const grip = rotate(carry.rotation, carry.own[0]?.at ?? [0, 0, 0])
  const height = carry.kind === 'new' ? -lowest(shape, carry.rotation) : carry.lead.position[1]
  // On its level the snap point is at the pointer, in front of other parts the middle of the part.
  const middle = rotate(carry.rotation, mean(shape.box))
  const off = front ? add(grip, middle, -1) : ([0, 0, 0] as Vec3)
  const up = front ? rise(at[1] - middle[1] - height) : 0
  carry.pose = { rotation: carry.rotation, position: [snap(at[0] + off[0]) - grip[0], height + up, snap(at[2] + off[2]) - grip[2]] }
}

/** Where to hold the lead so that the part under the pointer doesn't hide it. Nothing if `behind`, where it would be otherwise, is in plain sight. */
function inFront(carry: Carry, view: View, shape: Part, behind: Vec3, x: number, y: number): Vec3 | undefined {
  const met = view.meet(x, y, carry.rest)
  if (!met) return
  const sight = view.lookFrom(met)
  if (dot(add(behind, met, -1), sight) <= 0) return
  return add(met, sight, -Math.min(distance(...shape.box), view.project(met).depth) / 2) // never past the camera
}

/**
 * Lays a row of the held part from `start`, where it was when the drag began, to the pointer.
 * The row turns in quarter turns: around the joint if the part is snapped to something, otherwise level with the floor.
 * From a sprocket it leaves straight on, one way or the other.
 */
export function stretchCarry(carry: Carry, start: Pose, view: View, library: Map<string, Part>, x: number, y: number) {
  carry.wound = 0
  const { male, female } = rowEnds(library.get(carry.lead.part)!)!
  const step = add(male.at, female.at, -1)
  const isJoint = (c: Connector) => carry.snappedAt !== null && distance(inWorld(c, start).at, carry.snappedAt) < 0.01
  const joint = carry.own.find(isJoint)
  const axis = joint ? inWorld(joint, start).dir : ([0, 1, 0] as Vec3)
  const center = carry.snappedAt ?? inWorld(female, start).at
  // A row grows from the end that isn't taken. With both ends free it can go either way, which makes up for half the turns.
  const ways = isJoint(female) ? [1] : isJoint(male) ? [-1] : [1, -1]

  let turns = [0, 1, 2, 3].slice(0, 4 / ways.length).map((quarter) => turn(axis, (quarter * Math.PI) / 2))
  if (joint && carry.lean) {
    const straight = turn(axis, carry.lean * (1 - carry.gapSpin / (Math.PI / 2)))
    turns = [straight, compose(turn(rotate(straight, inWorld(joint, start).side), Math.PI), straight)]
  }

  let best = { miss: Infinity, pose: start, way: 1, count: 1 }
  for (const by of turns) {
    const pose = { rotation: compose(by, start.rotation), position: add(center, rotate(by, add(start.position, center, -1))) }
    for (const way of ways) {
      const from = inWorld(way > 0 ? female : male, pose).at
      const along = times(rotate(pose.rotation, step), way)
      // Pointing straight at or away from the camera, a tiny move would add a great many parts.
      if (Math.abs(dot(along, view.lookFrom(from))) > 0.9 * distance(male.at, female.at)) continue
      const to = view.onLine(x, y, from, add(from, along, LONGEST_ROW))
      const spot = view.project(to)
      const miss = Math.hypot(spot.x - x, spot.y - y)
      const count = Math.max(1, Math.round(distance(from, to) / distance(male.at, female.at)))
      if (miss < best.miss - 2) best = { miss, pose, way, count } // on a near tie, turn as little as possible
    }
  }

  const { lead } = carry
  carry.parts = Array.from({ length: best.count }, (_, i) => ({
    ...lead,
    id: lead.id + i,
    position: add(lead.position, rotate(lead.rotation, step), i * best.way),
  }))
  // The next part handed out then carries straight on from the row.
  Object.assign(carry, { pose: best.pose, rotation: best.pose.rotation, spin: 0, flip: false })
}

/**
 * Lays chain from `start`, where the held link was when the drag began, around the sprocket it is on to the pointer.
 * It winds and unwinds with the pointer, either way around, and stops where other chain is in the way.
 */
export function windCarry(carry: Carry, start: Pose, view: View, x: number, y: number) {
  const { lead, lean, own, targets } = carry
  const hinge = carry.snappedAt!
  const joint = own.map((c) => inWorld(c, start)).find((c) => distance(c.at, hinge) < 0.01)!
  const spun = (lean * carry.gapSpin) / (Math.PI / 2)
  const outward = rotate(turn(joint.dir, lean - spun), joint.side)
  const center = add(hinge, outward, -HALF_PITCH / 2 / Math.sin(lean))
  const teeth = Math.round(Math.PI / lean)
  const turnAround = (pose: Pose, by: Quat, middle: Vec3): Pose => ({
    rotation: compose(by, pose.rotation),
    position: tidy(add(middle, rotate(by, add(pose.position, middle, -1)))),
  })
  const toGap = (i: number) => turn(joint.dir, -2 * lean * i)

  const off = Array.from({ length: teeth }, (_, i) => {
    const spot = view.project(add(center, rotate(toGap(i), add(hinge, center, -1))))
    return Math.hypot(spot.x - x, spot.y - y)
  })
  // The shorter way from the last gap, so going all the way around closes the chain instead of starting over.
  const moved = off.indexOf(Math.min(...off)) - carry.wound
  carry.wound += moved - teeth * Math.round(moved / teeth)

  /** Whether both ends of a link are in free gaps, and it doesn't lie on top of another link. */
  const isFree = (pose: Pose) => {
    const met = own.flatMap((c) => targets.filter((t) => canJoin(c, t) && distance(inWorld(c, pose).at, t.at) < 0.1))
    const links = met.filter((t) => t.lean === 0).map((t) => t.on)
    return met.filter((t) => t.lean).length === 2 && new Set(links).size === links.length
  }
  const way = Math.sign(carry.wound)
  const bent = turnAround(start, turn(joint.dir, -spun), hinge)
  const first = way < 0 ? turnAround(bent, turn(outward, Math.PI), hinge) : bent
  const poses = Array.from({ length: Math.min(Math.abs(carry.wound), teeth) }, (_, i) => turnAround(first, toGap(i * way), center))
  const blocked = poses.findIndex((pose) => !isFree(pose))
  const links = blocked < 0 ? poses : poses.slice(0, blocked)
  if (!links.length) links.push(start)

  carry.pose = links[0]
  carry.parts = links.map((pose, i) => follow({ ...lead, ...pose, id: lead.id + i }, carry.pose, lead))
  // The next link handed out then goes on around.
  Object.assign(carry, { rotation: links.at(-1)!.rotation, spin: 0, flip: false })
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
  if (carry.snappedAt) carry[carry.lean ? 'gapSpin' : 'spin'] += radians
  else carry.rotation = compose(by, carry.rotation)
}
