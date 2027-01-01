import type { Connector } from './connectors.ts'
import type { Part } from './part.ts'
import type { PlacedPart, Pose } from './project.ts'
import { HALF_PITCH } from './shape.ts'
import { add, angleBetween, compose, cross, distance, dot, flatten, inverse, length, mean, NO_TURN, rotate, tidy, times, turn, turnBetween, type Vec3 } from './vec.ts'

/** What each connector fits into. */
const FITS: Partial<Record<Connector['kind'], Connector['kind'][]>> = {
  pin: ['hole'],
  shaft: ['hole', 'socket'],
  rim: ['tire'],
}

const isMale = (c: Connector) => c.kind in FITS

export function canJoin(a: Connector, b: Connector): boolean {
  const [male, female] = isMale(a) ? [a, b] : [b, a]
  if (!FITS[male.kind]?.includes(female.kind)) return false
  return male.size === female.size && (female.through || female.thin || male.tip === true)
}

/** Whether two connectors that fit already point the right way to join. */
export function inLine(a: Connector, b: Connector): boolean {
  const along = dot(a.dir, b.dir)
  return ((isMale(a) ? b : a).through ? Math.abs(along) : -along) > 0.999
}

/** The two ends that let a part join its own kind in a straight row, as chain links do. */
export function rowEnds({ connectors }: Part): { male: Connector; female: Connector } | undefined {
  for (const male of connectors.filter(isMale))
    for (const female of connectors) if (canJoin(male, female) && inLine(male, female)) return { male, female }
}

export const inWorld = (c: Connector, pose: Pose): Connector => ({
  ...c,
  at: add(pose.position, rotate(pose.rotation, c.at)),
  dir: rotate(pose.rotation, c.dir),
  side: rotate(pose.rotation, c.side),
})

export interface JoinOptions {
  /** Direction the camera looks. Pins go in from the camera's side. Without it, the part is only turned as far as it has to be. */
  view?: Vec3
  /** Turn the part the other way round, where both ways fit. */
  flip: boolean
  /** Extra turn around the joint, in radians. */
  spin: number
}

/** Where a part must go so that its connector `own` joins `target`, which is already in world space. */
export function join(own: Connector, pose: Pose, target: Connector, { view, flip, spin }: JoinOptions): Pose {
  const female = isMale(own) ? target : own
  const now = rotate(pose.rotation, own.dir)
  const lean = target.lean ?? own.lean
  let dir = times(target.dir, -1)
  if (female.through && lean !== 0) {
    const wanted = own.kind === 'pin' && view ? view : now
    if (dot(dir, wanted) < 0 !== flip) dir = times(dir, -1)
  }
  let rotation = compose(turnBetween(now, dir), pose.rotation)

  const side = rotate(rotation, own.side)
  const angle = Math.atan2(dot(cross(side, target.side), dir), dot(side, target.side))
  const quarter = Math.PI / 2
  let by = angle + spin
  // Turn to the nearest quarter turn from the target, which squares up shafts and keeps parts on the grid.
  if (lean === undefined) by -= view ? quarter * Math.round(angle / quarter) : angle
  else if (lean) {
    // Chain bends from gap to gap. Each quarter turn of spin takes the link one step out instead, first to straight on.
    const out = lean * (spin / quarter - 1)
    // A link always goes outside the sprocket, but a sprocket can go on either side of a chain.
    const half = target.lean ? 0 : Math.round(angle / Math.PI)
    by = angle - Math.PI * half + (target.lean ? out : out * dot(dir, target.dir) * (half % 2 ? 1 : -1))
  }
  rotation = compose(turn(dir, by), rotation)
  return { rotation, position: tidy(add(target.at, rotate(rotation, own.at), -1)) }
}

/** Moves a whole group the way its lead part moved. */
export function follow<T extends Pose>(part: T, from: Pose, to: Pose): T {
  const change = compose(to.rotation, inverse(from.rotation))
  return {
    ...part,
    rotation: compose(change, part.rotation),
    position: tidy(add(to.position, rotate(change, add(part.position, from.position, -1)))),
  }
}

/** Turns a whole piece, no further than it has to, so that its connector `own` joins `target`. Both are in world space. */
export function turnToMeet(piece: PlacedPart[], own: Connector, target: Connector, { flip, spin }: Omit<JoinOptions, 'view'>): PlacedPart[] {
  const still: Pose = { position: [0, 0, 0], rotation: NO_TURN }
  // Where both ways are as far, a pin goes in from above, so the rest of its piece doesn't end up in the floor.
  const turned = join(own, still, target, { view: add(own.dir, [0, -0.1, 0]), flip, spin })
  return piece.map((p) => follow(p, still, turned))
}

export interface Joint {
  /** Part ids and the index of the connector used on each. */
  male: [part: number, connector: number]
  female: [part: number, connector: number]
}

const JOINED = 0.3 // mm

/** Every place where two parts are joined. */
export function findJoints(parts: PlacedPart[], library: Map<string, Part>): Joint[] {
  const cell = (v: number) => Math.floor(v / 2)
  const cells = new Map<string, { part: number; index: number; world: Connector }[]>()
  const males: { part: number; index: number; world: Connector }[] = []
  for (const placed of parts) {
    library.get(placed.part)?.connectors.forEach((c, index) => {
      const entry = { part: placed.id, index, world: inWorld(c, placed) }
      if (isMale(c)) return void males.push(entry)
      const key = entry.world.at.map(cell).join()
      cells.get(key)?.push(entry) ?? cells.set(key, [entry])
    })
  }
  const joints: Joint[] = []
  for (const male of males) {
    const near = male.world.at.map((v) => [...new Set([cell(v - JOINED), cell(v + JOINED)])])
    for (const x of near[0])
      for (const y of near[1])
        for (const z of near[2])
          for (const female of cells.get([x, y, z].join()) ?? []) {
            if (female.part === male.part || distance(female.world.at, male.world.at) > JOINED) continue
            if (Math.abs(dot(female.world.dir, male.world.dir)) < 0.999 || !canJoin(male.world, female.world)) continue
            joints.push({ male: [male.part, male.index], female: [female.part, female.index] })
          }
  }
  return joints
}

/**
 * How far a part held by `joint` turns around it so that the most of its other snap points meet free ones too, with
 * the least turning. 0 if that joins nothing more. `own` is the part's snap points as it is held, and all are in world space.
 */
export function swing(joint: Connector, own: Connector[], targets: Connector[]): number {
  const from = (c: Connector) => add(c.at, joint.at, -1)
  const flat = (c: Connector) => flatten(from(c), joint.dir)
  const reach = Math.max(...own.map((c) => length(from(c)))) + JOINED
  const near = targets.filter((t) => length(from(t)) < reach)
  const joined = (by: number) => {
    const spin = turn(joint.dir, by)
    return own.filter((c) => {
      const [at, dir] = [add(joint.at, rotate(spin, from(c))), rotate(spin, c.dir)]
      return near.some((t) => canJoin(c, t) && distance(at, t.at) < JOINED && Math.abs(dot(dir, t.dir)) > 0.999)
    }).length
  }
  const angles = own.flatMap((c) =>
    length(flat(c)) < 1 // on the joint itself, where turning moves nothing
      ? []
      : near.filter((t) => canJoin(c, t) && Math.abs(length(from(c)) - length(from(t))) < JOINED).map((t) => angleBetween(flat(c), flat(t), joint.dir)),
  )
  let best = { by: 0, count: joined(0) }
  for (const by of new Map(angles.map((a) => [Math.round(a * 1e4), a])).values()) {
    const count = joined(by)
    if (count > best.count || (count === best.count && Math.abs(by) < Math.abs(best.by) - 1e-4)) best = { by, count }
  }
  return best.by
}

/** The parts in `start` and every part joined to them, directly or through others. */
export function joinedTo(start: Iterable<number>, joints: Joint[]): Set<number> {
  const piece = new Set(start)
  for (let before = 0; before < piece.size; ) {
    before = piece.size
    for (const { male, female } of joints) if (piece.has(male[0]) || piece.has(female[0])) piece.add(male[0]).add(female[0])
  }
  return piece
}

/** Within 60 degrees of straight behind the pull. */
const BEHIND = 0.5

/**
 * The parts that come along when `id` is pulled out of its piece. Whatever hangs off it on the side being pulled away
 * from stays, and the rest follows, so a part in the middle splits the piece in two instead of coming out alone.
 * `behind` scores a point from 1 (straight behind the pull) to -1 (straight ahead).
 */
export function pullOff(id: number, parts: PlacedPart[], library: Map<string, Part>, behind: (at: Vec3) => number): Set<number> {
  const byId = new Map(parts.map((p) => [p.id, p]))
  const shapeOf = (part: number) => library.get(byId.get(part)!.part)!
  const own: Joint[] = []
  const others: Joint[] = []
  for (const j of findJoints(parts, library)) (j.male[0] === id || j.female[0] === id ? own : others).push(j)

  const branches: { ids: Set<number>; spots: Vec3[] }[] = []
  for (const { male, female } of own) {
    const [mine, other] = male[0] === id ? [male, female[0]] : [female, male[0]]
    const joint = inWorld(shapeOf(id).connectors[mine[1]], byId.get(id)!)
    // The joint is inside this part, so step out to the side the other part is on. That tells stacked beams apart.
    const [low, high] = shapeOf(other).box
    const { position, rotation } = byId.get(other)!
    const middle = add(position, rotate(rotation, mean([low, high])))
    const out = dot(joint.dir, add(middle, joint.at, -1))
    const spot = add(joint.at, joint.dir, Math.max(-HALF_PITCH, Math.min(HALF_PITCH, out)))
    const known = branches.find((b) => b.ids.has(other))
    if (known) known.spots.push(spot)
    else branches.push({ ids: joinedTo([other], others), spots: [spot] })
  }

  // A pin holding nothing else isn't a side to split from. It stays in the part, unless pins are all there is.
  const isLoosePin = (b: { ids: Set<number> }) => b.ids.size === 1 && shapeOf([...b.ids][0]).connectors.every((c) => c.kind === 'pin')
  const pins = branches.filter(isLoosePin)
  const sides = branches
    .filter((b) => !isLoosePin(b))
    .map((b) => ({ ids: b.ids, score: behind(mean(b.spots)) }))
    .sort((a, b) => b.score - a.score)
  if (!sides.length) return new Set([id])
  const follows = sides.filter((s, i) => i > 0 && (s.score < BEHIND || i === sides.length - 1))
  return new Set([id, ...[...pins, ...follows].flatMap((b) => [...b.ids])])
}
