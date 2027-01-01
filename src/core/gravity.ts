import RAPIER, { type ImpulseJoint, type JointAxesMask, type JointAxis, type RevoluteImpulseJoint, type RigidBody, type Shape, type World } from '@dimforge/rapier3d-compat'
import { spanAlong } from './blocking.ts'
import { GRAVITY, GRIP, isLink, massOf, type Hinge } from './bodies.ts'
import type { Tether } from './cables.ts'
import { meet, placeTeeth, pushOf, type Mesh } from './gears.ts'
import type { Part } from './part.ts'
import type { Cable, PlacedPart, Pose } from './project.ts'
import { follow } from './snap.ts'
import { add, angleBetween, anySide, compose, cross, distance, dot, flatten, inverse, least, length, mean, NO_TURN, rotate, times, turn, turnBetween, unit, type Quat, type Vec3 } from './vec.ts'
import { findWorks, runChains, SPEED, type Drive } from './works.ts'

/** Seconds. */
const STEP = 1 / 120
/** Parts that only touch overlap up to this much in the CAD. Solids are smaller by half of it all around, so that those have room. */
const TOUCHING = 0.3
/** A chain link's bar, measured in the CAD. */
const BAR = { radius: 1.6, half: 3.25 }
/** What falls moves further in a step than thin parts are thick, and would pass through them. So all bodies look this far ahead for what they are about to hit. */
const AHEAD = 25
/**
 * The solver leaves chain a little stretchy, and even a hundredth of a millimetre a link makes it hang visibly. So links
 * of a closed chain are a hair short and nearly weightless: chain that fits stays taut, and chain that is too long sags.
 */
const TAUT = { shorter: 0.02, weight: 0.02 }
/** Everything is at rest once nothing has strayed further than this from where it was, for a whole second. A tire can rock by less forever. */
const STILL = 2.5
/**
 * Rounded parts have thousands of corners, and the engine then rests them on a sliver of a side while others sink in and
 * kick them out again. So on the floor each body stands on small balls instead, and solids keep only corners this far
 * apart. A part that fills this much of the box around it counts as a box, which is steadier still, and the only shape that
 * stops a thin part that falls fast: the engine lets that sink into any other, or pass through it. The box is the one inside
 * the part's rounded corners, or a beam would be stopped by what is beside its end as it turns. Inside a wheel that box is half
 * of the one around it, and inside the shortest beam 0.6 of it, so a part with a box below `ROUND` is round, and no box.
 * shortcut: what meets a beam at its edge sinks in by 2 mm, as far as its box is smaller there. Upgrade once the engine stops fast
 * parts at rounded shapes as well.
 */
const APART = { solid: 5, feet: 3 }
const BOXY = 0.8
const ROUND = 0.55
/**
 * A bent part is cut along a grid of half the distance between holes, which the sides of VEX parts lie on. It is cut if its pieces
 * take up less than `most` of the solid around it.
 * shortcut: a part stays whole, and so counts as filled in, if the box around it has more than `cells` cells or if it comes out in
 * more than `pieces`: a wheel, a tire, a curved panel. Those would take longer to cut than all the rest of the start. Upgrade by
 * cutting parts when they are converted.
 */
const CUT = { cell: 6.35, most: 0.9, cells: 128, pieces: 12 }
/** Thinning has to leave this much of a solid. Of a narrow part it can leave nothing. */
const ENOUGH = 0.5
const FOOT = 0.1
/** Lets the feet of an omni wheel slide, as its rollers let it go aside. */
const OMNI = { part: '228-2536', friction: 0.1 }
/** A motor gives this far, in radians, at its full torque, and resists what turns it faster or slower than it wants to go by this much. */
const SERVO = { gives: 0.02, damping: 2e8 }
/** A motor is stuck once it has got no further for this many seconds than a tenth of its speed would take it. */
const STUCK = 0.3
/**
 * What geared bodies are at least as hard to turn as, in g mm²: the works inside a motor for its own shaft, and as much of that for
 * the others as gets through to them. The solver hands forces on from body to body, and between very light ones it takes too long.
 */
const ROTOR = { own: 1e5, least: 1e3, most: 1e6, idle: 5e3 }
/** What touches what: solids each other, and feet the floor. The first half says what it is, the second what it touches. */
const TOUCHES = { solid: 0x0001_0001, feet: 0x0002_0004, floor: 0x0004_0002 }
/** Each tread touches only a floor of its own. There is room for 13 of them. */
const treadTouches = (nth: number) => 0x0001_0001 << (3 + (nth % 13))
/**
 * A hand pulls the spot it holds towards the pointer as a spring does, with `force` at most, of which 1e6 is a newton. It pulls that
 * hard once the pointer is `reach` millimetres away. What it carries whole it also keeps from turning, as a hand `wide` millimetres
 * wide would. A motor that is off gives way to it at the torque `yields`, on top of what the motor carries.
 */
const HAND = { force: 2e7, reach: 5, wide: 100, yields: 2e7 }
/** Loaded only once. A second time would take the memory away from robots that are falling already. */
const engine = RAPIER.init()

const AXES: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
const vector = ([x, y, z]: Vec3) => ({ x, y, z })
const quaternion = ([x, y, z, w]: Quat) => ({ x, y, z, w })

/** A solid piece of a part, in the part's own coordinates. */
interface Solid extends Pose {
  shape: Shape
}

const pointsIn = (list: ArrayLike<number>) => Array.from({ length: list.length / 3 }, (_, i): Vec3 => [list[i * 3], list[i * 3 + 1], list[i * 3 + 2]])

/** A turn by a little, around no line that parts lie along. */
const ASKEW = turn(unit([1, 2, 3]), 0.1)

/**
 * The smallest solid without hollows around these points. Once in a few hundred times the engine finds none, when points that
 * lie in a line come out a hair beside it. It then tries again with all of them turned a little, which leaves them other hairs.
 */
function wrap(points: Vec3[], world: World, tries = 3): { corners: Vec3[]; volume: number } {
  const wrapped = points.length > 3 && RAPIER.ColliderDesc.convexHull(new Float32Array(points.flat()))
  if (!wrapped) return { corners: [], volume: 0 }
  try {
    const probe = world.createCollider(wrapped)
    const found = { corners: pointsIn(probe.vertices()), volume: probe.volume() }
    world.removeCollider(probe, false)
    return found
  } catch (error) {
    if (!tries) throw error
    const { corners, volume } = wrap(points.map((p) => rotate(ASKEW, p)), world, tries - 1)
    return { corners: corners.map((p) => rotate(inverse(ASKEW), p)), volume }
  }
}

/** Leaves out points closer than this to others, and keeps the outermost. Thin parts keep both their sides. */
function thin(points: Vec3[], most: number): Vec3[] {
  if (!points.length) return []
  const middle = mean(points)
  const gap = [0, 1, 2].reduce((least, k) => Math.min(least, 0.8 * points.reduce((far, p) => Math.max(far, 2 * Math.abs(p[k] - middle[k])), 0)), most)
  const kept: Vec3[] = []
  for (const p of points.toSorted((a, b) => distance(b, middle) - distance(a, middle))) if (kept.every((q) => distance(p, q) >= gap)) kept.push(p)
  return kept
}

/** What is left of a flat shape on one side of a plane across an axis. */
function clip(shape: Vec3[], axis: number, at: number, isBelow: boolean): Vec3[] {
  const isIn = (p: Vec3) => (isBelow ? p[axis] <= at : p[axis] >= at)
  return shape.flatMap((p, i) => {
    const q = shape[(i + 1) % shape.length]
    if (isIn(p) === isIn(q)) return isIn(p) ? [p] : []
    const cut = add(p, add(q, p, -1), (at - p[axis]) / (q[axis] - p[axis]))
    return isIn(p) ? [p, cut] : [cut]
  })
}

/**
 * The corners of each piece of a part that isn't convex, from all its `corners`. Its surface is cut along a grid, and cells with something in them are
 * joined to a block for as long as a whole layer of them is there. So the two legs of an L come out as two pieces, and no piece
 * fills in a hollow wider than a cell. Returns nothing for a part that stays whole.
 */
function cutUp({ indices, box }: Part, corners: Vec3[]): Vec3[][] {
  const sides = add(box[1], box[0], -1)
  const count = sides.map((side) => Math.max(1, Math.ceil(side / CUT.cell - 0.15)))
  if (count[0] * count[1] * count[2] > CUT.cells) return []
  // The sides of a part are a hair inside the grid, so it lies in the middle of its cells.
  const from = box[0].map((low, k) => low - (count[k] * CUT.cell - sides[k]) / 2)
  const key = ([i, j, k]: number[]) => (i * count[1] + j) * count[2] + k
  /** All cells from `low` to `high`. */
  const among = (low: number[], high: number[]) => {
    const cells: number[][] = []
    for (let i = low[0]; i <= high[0]; i++) for (let j = low[1]; j <= high[1]; j++) for (let k = low[2]; k <= high[2]; k++) cells.push([i, j, k])
    return cells
  }
  /** The cell that each corner lies in, and the number of that cell. */
  const lies = corners.map((p) => p.map((at, k) => Math.min(count[k] - 1, Math.max(0, Math.floor((at - from[k]) / CUT.cell)))))
  const cell = lies.map(key)
  /** Which block each cell is in: none if nothing is in it, and -1 until it is in one. */
  const blockOf: (number | undefined)[] = []
  for (const at of cell) blockOf[at] = -1
  /** Each triangle that reaches into more than one cell, with the cells that it reaches from and to. */
  const wide: { own: Vec3[]; low: number[]; high: number[] }[] = []
  for (let n = 0; n < indices.length; n += 3) {
    const [a, b, c] = [indices[n], indices[n + 1], indices[n + 2]]
    if (cell[a] === cell[b] && cell[a] === cell[c]) continue
    const [low, high] = [Math.min, Math.max].map((most) => [0, 1, 2].map((k) => most(lies[a][k], lies[b][k], lies[c][k])))
    wide.push({ own: [corners[a], corners[b], corners[c]], low, high })
  }
  /** What of a triangle lies in the cells from `low` to `high`. */
  const within = (triangle: (typeof wide)[number], low: number[], high: number[]) => {
    let shape = triangle.own
    for (let axis = 0; axis < 3 && shape.length; axis++) {
      if (triangle.low[axis] < low[axis]) shape = clip(shape, axis, from[axis] + low[axis] * CUT.cell, false)
      if (triangle.high[axis] > high[axis]) shape = clip(shape, axis, from[axis] + (high[axis] + 1) * CUT.cell, true)
    }
    return shape
  }
  // A triangle can pass through cells that none of its corners lie in.
  for (const triangle of wide)
    for (const at of among(triangle.low, triangle.high)) if (blockOf[key(at)] === undefined && within(triangle, at, at).length) blockOf[key(at)] = -1
  const blocks: [number[], number[]][] = []
  const order = [0, 1, 2].sort((a, b) => count[b] - count[a])
  for (const low of among([0, 0, 0], count.map((n) => n - 1))) {
    if (blockOf[key(low)] !== -1) continue
    const high = [...low]
    for (const axis of order)
      while (high[axis] + 1 < count[axis] && among(low.with(axis, high[axis] + 1), high.with(axis, high[axis] + 1)).every((at) => blockOf[key(at)] === -1)) high[axis]++
    for (const at of among(low, high)) blockOf[key(at)] = blocks.length
    blocks.push([low, high])
  }
  if (blocks.length < 2 || blocks.length > CUT.pieces) return []
  const pieces = blocks.map((): Vec3[] => [])
  cell.forEach((at, n) => pieces[blockOf[at]!].push(corners[n]))
  for (const triangle of wide)
    blocks.forEach(([low, high], n) => {
      const shape = within(triangle, low, high)
      if (shape !== triangle.own) pieces[n].push(...shape) // one that was not cut lies in the block whole, and its corners are in already
    })
  return pieces
}

/**
 * A part as solid pieces.
 * shortcut: a part that looks like a box from outside counts as one, even if it is hollow. Upgrade when one gets in the way.
 */
function solidsOf(part: Part, { corners, volume }: ReturnType<typeof wrap>, world: World): Solid[] {
  const solid = (around: Vec3[]): Solid[] => (around.length ? [{ shape: new RAPIER.ConvexPolyhedron(new Float32Array(around.flat())), position: [0, 0, 0], rotation: NO_TURN }] : [])
  const hull = (among: Vec3[]) => solid(wrap(among, world).corners)
  const points = pointsIn(part.positions)
  if (isLink(part)) {
    const { at, dir } = part.connectors.find((c) => c.kind === 'rim' && c.lean === 0)!
    const out = (p: Vec3) => dot(add(p, at, -1), dir)
    const bar = { shape: new RAPIER.Capsule(BAR.half, BAR.radius), position: at, rotation: turnBetween([0, 1, 0], dir) }
    return [bar, ...hull(points.filter((p) => out(p) > BAR.half)), ...hull(points.filter((p) => out(p) < -BAR.half))]
  }
  const gaps = part.connectors.filter((c) => c.kind === 'tire' && c.lean)
  const sides = add(part.box[1], part.box[0], -1)
  // The box inside the part: across its two long sides, a side moves in until both of its corners are on the part.
  const cut: [Vec3, Vec3] = [[0, 0, 0], [0, 0, 0]]
  const [a, b] = [0, 1, 2].filter((k) => sides[k] > Math.min(...sides))
  if (b !== undefined)
    for (const i of [0, 1])
      for (const j of [0, 1]) {
        const by = corners.reduce((least, p) => Math.min(least, Math.hypot(p[a] - part.box[i][a], p[b] - part.box[j][b])), Infinity) / Math.SQRT2
        cut[i][a] = Math.max(cut[i][a], by)
        cut[j][b] = Math.max(cut[j][b], by)
      }
  const [low, high] = [add(part.box[0], cut[0]), add(part.box[1], cut[1], -1)]
  const [x, y, z] = add(high, low, -1)
  const all = sides[0] * sides[1] * sides[2]
  if (!gaps.length && volume > BOXY * all && x * y * z > ROUND * all) {
    const half = [x, y, z].map((side) => Math.max(0.1, (side - TOUCHING) / 2))
    return [{ shape: new RAPIER.Cuboid(half[0], half[1], half[2]), position: mean([low, high]), rotation: NO_TURN }]
  }
  if (!gaps.length) {
    /** A solid with fewer corners, each moved in by half of what touching parts overlap, but not past the middle of a thin one. */
    const smaller = (whole: ReturnType<typeof wrap>) => {
      const fewer = wrap(thin(whole.corners, APART.solid), world)
      const kept = fewer.volume > ENOUGH * whole.volume ? fewer.corners : whole.corners
      const middle = mean(kept)
      return solid(kept.map((p) => p.map((at, k) => at - Math.max(-TOUCHING / 2, Math.min(TOUCHING / 2, at - middle[k]))) as Vec3))
    }
    const pieces = cutUp(part, points).map((piece) => wrap(piece, world)).filter((piece) => piece.volume > 1)
    const isBent = pieces.length > 1 && pieces.reduce((sum, piece) => sum + piece.volume, 0) < CUT.most * volume
    return (isBent ? pieces : [{ corners, volume }]).flatMap(smaller)
  }
  // A sprocket is a round middle with a piece for each tooth, so that the bars of a chain fit in between.
  const [{ at, dir, lean }] = gaps
  const reach = length(at)
  const far = (p: Vec3) => length(flatten(p, dir))
  const teeth = gaps.flatMap(({ side }) => {
    const middle = rotate(turn(dir, lean!), side)
    return hull(points.filter((p) => far(p) > reach - 1 && dot(p, middle) > far(p) * Math.cos(lean! + 0.01)))
  })
  return [...hull(points.filter((p) => far(p) < reach - BAR.radius)), ...teeth]
}

export type Gravity = Awaited<ReturnType<typeof startGravity>>

/** A spot on a part, as `spotIn` gives it, and where a hand wants it. */
export interface Hold {
  id: number
  at: Vec3
  to: Vec3
}

const NOWHERE: Pose = { position: [0, 0, 0], rotation: NO_TURN }
function poseOf(body: RigidBody): Pose {
  const [at, { x, y, z, w }] = [body.translation(), body.rotation()]
  return { position: [at.x, at.y, at.z], rotation: [x, y, z, w] }
}
/** Where a body is this many seconds later if it goes on as it does. */
function ahead(body: RigidBody, seconds: number): Pose {
  const { position, rotation } = poseOf(body)
  const [speed, spin, middle] = [body.linvel(), body.angvel(), body.worldCom()].map(({ x, y, z }): Vec3 => [x, y, z])
  const by = length(spin) ? turn(unit(spin), length(spin) * seconds) : NO_TURN
  return { position: add(add(middle, speed, seconds), rotate(by, add(position, middle, -1))), rotation: compose(by, rotation) }
}
const placed = ({ position, rotation }: Pose, at: Vec3) => add(position, rotate(rotation, at))
const within = ({ position, rotation }: Pose, spot: Vec3) => rotate(inverse(rotation), add(spot, position, -1))

/** A point that moves along with a body. */
interface Mark {
  body: RigidBody
  at: Vec3
}
const placeOf = ({ body, at }: Mark) => placed(poseOf(body), at)

/**
 * Lets parts fall onto the floor. What is joined holds together, turns on its hinges and slides on its rails, motors run and
 * hold what weighs on them, gears, chains and belts turn what they are on, and cables and ropes keep loose parts from getting far.
 * It goes by the robot as it is built, and starts with its parts where they are `now`.
 */
export async function startGravity(model: PlacedPart[], cables: Cable[], library: Map<string, Part>, now = model, tethers: Tether[] = []) {
  await engine
  const works = findWorks(model, cables, library, false)
  const { bodies, bodyOf, closed, running } = works
  // Whatever is below the floor would be thrown out of it.
  const lowest = now.reduce((low, p) => Math.min(low, spanAlong(p, library.get(p.part)!, [0, 1, 0])[0]), 0)
  const starts = new Map(now.map((p) => [p.id, { ...p, position: add(p.position, [0, -lowest, 0]) }]))

  const world = new RAPIER.World(vector([0, 0, 0]))
  world.lengthUnit = 10
  // Few steps with many rounds in each keep gears and motors stiff, and are fast. Only chain takes small steps, or it bends the wrong way.
  const hasLinks = model.some((p) => isLink(library.get(p.part)!))
  world.numSolverIterations = hasLinks ? 16 : 4
  world.numInternalPgsIterations = hasLinks ? 8 : 32
  world.maxCcdSubsteps = 0 // nothing is fast enough to need it, and it takes far longer than all the rest
  world.integrationParameters.contact_natural_frequency = 240 // the usual 30 lets chain sink into its sprocket
  /** A floor that could move, as that frequency doesn't count for what is fixed. */
  function layFloor(touches: number) {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicVelocityBased())
    world.createCollider(RAPIER.ColliderDesc.cuboid(1e5, 100, 1e5).setTranslation(0, -100, 0).setFriction(0.8).setCollisionGroups(touches), body)
    return body
  }
  layFloor(TOUCHES.floor)

  const teethOf = ({ between, teeth }: Drive, poses = between.map((i) => poseOf(held[i]))) => teeth.map((t, i) => placeTeeth(placeTeeth(t, own[between[i]]), poses[i])) as Mesh['teeth']
  const chains = runChains(model, works, (drive) => teethOf(drive))
  const isFollowing = bodies.map((members) => members.some((p) => chains.ids.has(p.id)))
  /**
   * A tread that runs pushes the floor back. Here its feet stand still instead, on the belt itself or on what carries its sprockets,
   * and a floor of its own moves under them as fast as the tread would go back there.
   * shortcut: nothing else touches links that run. Upgrade when robots have to climb, or to carry loose parts on them.
   */
  const treads = works.loops
    .flatMap(({ wheels, links, belt }) => {
      const around = belt === undefined ? links : [belt]
      if (!around.length) return []
      // One that is outside of the tread turns the other way, but it is never the lowest.
      const { id, teeth } = wheels.reduce((low, w) => (w.teeth.at[1] < low.teeth.at[1] ? w : low))
      const wheel = bodyOf.get(id)!
      const near = works.hinges.flatMap(({ between }) => (between.includes(wheel) ? between : [])).find((i) => i !== wheel && !isFollowing[i])
      const grams = links.reduce((sum, id) => sum + massOf(library.get(starts.get(id)!.part)!), 0)
      return [{ wheel, on: belt === undefined ? (near ?? wheel) : bodyOf.get(belt)!, radius: teeth.radius, around, grams }]
    })
    .map((tread, nth) => ({ ...tread, touches: treadTouches(nth), floor: layFloor(treadTouches(nth)) }))
  const inTreads = new Set(treads.flatMap(({ around }) => around))

  const hulls = new Map([...new Set(model.map((p) => p.part))].map((id) => [id, wrap(pointsIn(library.get(id)!.positions), world)]))
  const solids = new Map([...hulls].map(([id, own]) => [id, solidsOf(library.get(id)!, own, world)]))
  /** The solid pieces of a part, where it is. */
  const piecesOf = (p: PlacedPart) => solids.get(p.part)!.map((s) => ({ shape: s.shape, at: vector(placed(p, s.position)), turned: quaternion(compose(p.rotation, s.rotation)) }))
  /**
   * The parts of other bodies that each part is in, as built or at the start: a shaft is in the holes of a beam, a gear between the
   * teeth of the next, a chain link in the one before, and anything in a hollow part, which counts as filled in. Pushing those apart
   * would burst the robot, so a part never touches what it is in. All other parts push each other, also those of two bodies that
   * share a hinge.
   */
  const into = new Map<number, Set<number>>()
  for (const poses of new Set([model, now])) {
    const where = new Map(poses.map((p) => [p.id, { p, reach: AXES.map((axis) => spanAlong(p, library.get(p.part)!, axis)) }]))
    bodies.forEach((members, a) =>
      bodies.slice(0, a).forEach((others, b) => {
        if (isFollowing[a] || isFollowing[b]) return
        for (const { p, reach } of members.map((p) => where.get(p.id)!))
          for (const { p: q, reach: other } of others.map((q) => where.get(q.id)!)) {
            if (reach.some(([low, high], k) => low > other[k][1] || high < other[k][0])) continue
            if (!piecesOf(p).some((s) => piecesOf(q).some((t) => s.shape.intersectsShape(s.at, s.turned, t.shape, t.at, t.turned)))) continue
            into.set(p.id, (into.get(p.id) ?? new Set()).add(q.id))
            into.set(q.id, (into.get(q.id) ?? new Set()).add(p.id))
          }
      }),
    )
  }
  /** The same for the engine: for each shape that is in others, one of its parts and what those are in. */
  const inside = new Map<number, { id: number; into: Set<number> }>()
  /** The engine only asks when it is also given a place for its messages. */
  const events = new RAPIER.EventQueue(true)
  const asked = {
    filterContactPair(one: number, two: number) {
      const [a, b] = [inside.get(one), inside.get(two)]
      return a && b && a.into.has(b.id) ? null : RAPIER.SolverFlags.COMPUTE_IMPULSE
    },
    filterIntersectionPair: () => true,
  }
  /** The outermost point of each body. The middle of a wheel or a swinging arm can stay where it is. */
  const tips: Mark[] = []
  /** Where the middle of each body is at the start. Its own coordinates count from there, or what carries others sinks into the floor as it tips. */
  const middles = bodies.map((): Vec3 => [0, 0, 0])
  const held = bodies.map((built, i): RigidBody => {
    if (isFollowing[i]) return world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
    const members = built.map((p) => starts.get(p.id)!)
    const hasLink = members.some((p) => isLink(library.get(p.part)!))
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setCanSleep(false).setGravityScale(closed.has(i) ? TAUT.weight : 1))
    body.setAngularDamping(2) // or wheels rock, and tilted robots sway, for far too long
    if (hasLink) body.setLinearDamping(1) // chain is so light that it would swing for far too long
    body.setSoftCcdPrediction(AHEAD)
    // One shape for each kind of part is far faster than one for each part, and still puts the weight where it is. Only parts that
    // are in others have shapes of their own, one for all that are in the same, and the engine asks before it lets those touch.
    for (const same of Map.groupBy(members, (p) => `${p.part} ${[...(into.get(p.id) ?? [])].sort()}`).values()) {
      const [{ id, part }] = same
      const pieces = same.flatMap(piecesOf)
      const shape = RAPIER.ColliderDesc.compound(pieces.map((s) => s.shape), pieces.map((s) => s.at), pieces.map((s) => s.turned))
      shape.setMass(massOf(library.get(part)!) * same.length).setFriction(hasLink ? 0.2 : 0.5).setCollisionGroups(TOUCHES.solid).setSolverGroups(0)
      const solid = world.createCollider(shape.setActiveHooks(into.has(id) ? RAPIER.ActiveHooks.FILTER_CONTACT_PAIRS : 0), body)
      if (into.has(id)) inside.set(solid.handle, { id, into: into.get(id)! })
    }
    const isOmni = members.some((p) => p.part === OMNI.part)
    function standOn(parts: PlacedPart[], touches: number, grams = 0) {
      const outline = parts.flatMap((p) => hulls.get(p.part)!.corners.map((v) => placed(p, v)))
      const feet = thin(wrap(outline, world).corners, APART.feet)
      const stand = RAPIER.ColliderDesc.compound(feet.map(() => new RAPIER.Ball(FOOT)), feet.map(vector), feet.map(() => quaternion(NO_TURN)))
      if (isOmni) stand.setFrictionCombineRule(RAPIER.CoefficientCombineRule.Min)
      if (feet.length) world.createCollider(stand.setMass(grams).setFriction(isOmni ? OMNI.friction : hasLink ? 0.2 : 0.5).setCollisionGroups(touches), body)
      return feet
    }
    const feet = standOn(members.filter((p) => !inTreads.has(p.id)), TOUCHES.feet)
    for (const { on, around, touches, grams } of treads) if (on === i) standOn(around.map((id) => starts.get(id)!), touches, grams)
    body.recomputeMassPropertiesFromColliders()
    const { x, y, z } = body.localCom()
    middles[i] = [x, y, z]
    body.setTranslation({ x, y, z }, false)
    for (let k = 0; k < body.numColliders(); k++) body.collider(k).setTranslationWrtParent({ x: -x, y: -y, z: -z })
    tips.push({ body, at: within(poseOf(body), feet[0] ?? members[0].position) })
    return body
  })
  // A first step of no length finds what touches, and solids don't push yet. Without it chain is pulled off its teeth before they are felt.
  // Nothing is joined yet: joints come out of such a step with their bodies moving, at up to 400 mm/s from a pose that Motion left,
  // and that can throw an arm further than its motor takes it back.
  world.timestep = 1e-9
  world.step(events, asked)
  world.timestep = STEP
  world.gravity = vector([0, -GRAVITY, 0])

  /** How each body gets from where it is built to its own coordinates. */
  const own = bodies.map(([first], i) => {
    const { position, rotation } = follow(NOWHERE, first, starts.get(first.id)!)
    return { position: add(position, middles[i], -1), rotation }
  })
  const spotOn = (body: number, spot: Vec3) => placed(own[body], spot)

  const hinges = works.hinges.filter(({ between: [a, b] }) => !isFollowing[a] && !isFollowing[b])
  const drives = works.drives.filter(({ between: [a, b] }) => !isFollowing[a] && !isFollowing[b])
  /**
   * The hinges that lead from the heaviest body of each piece to all others, and to which one. The engine solves these exactly, all at
   * once. What closes a way round is a joint of its own, which it only comes near to, and so are those of chain, which has too many.
   * shortcut: with 50 hinges a frame takes 13 ms, and with 100 it takes 73. Upgrade by only taking hinges in that carry much.
   */
  const tree = new Map<Hinge, number>()
  const roots = new Set<number>()
  /** The heaviest body of the piece that each body is in. */
  const rootOf = bodies.map((_, i) => i)
  const grams = bodies.map((members) => members.reduce((sum, p) => sum + massOf(library.get(p.part)!), 0))
  const found = new Set<number>()
  for (const root of [...bodies.keys()].sort((a, b) => grams[b] - grams[a])) {
    if (found.has(root)) continue
    roots.add(root)
    const piece = new Set([root])
    for (const from of piece) {
      found.add(from)
      for (const hinge of hinges) {
        const to = hinge.between[hinge.between[0] === from ? 1 : 0]
        if (!hinge.between.includes(from) || piece.has(to) || hinge.kind === 'link') continue
        piece.add(to)
        tree.set(hinge, to)
      }
    }
    for (const body of piece) rootOf[body] = root
  }

  /** A joint that locks nothing. It can carry a motor, a brake or stops. */
  const link = (a: number, b: number, onA: Vec3 = [0, 0, 0], onB = onA, axis: Vec3 = [1, 0, 0], locks = 0 as JointAxesMask) =>
    world.createImpulseJoint(RAPIER.JointData.generic(vector(onA), vector(onB), vector(axis), locks), held[a], held[b], true)
  const motors: { hinge: Hinge; joint: RevoluteImpulseJoint; axis: Vec3; angle: number; goal: number; told: number; from: number; stuck: number; carries: number }[] = []
  for (const hinge of hinges) {
    const { between: [a, b], at, kind, stops } = hinge
    const axis = rotate(own[a].rotation, hinge.axis)
    const onA = spotOn(a, at[0])
    // Motion can leave two bodies a hair apart. They stay so, and only links are pulled together.
    let onB = kind === 'link' ? spotOn(b, at[1]) : add(add(onA, middles[a]), middles[b], -1)
    if (kind === 'link' && closed.has(b)) onB = add(onB, unit(add(onB, spotOn(b, bodies[b][0].position), -1)), -TAUT.shorter)
    const between = (one: Vec3, two: Vec3) =>
      kind === 'ball' ? RAPIER.JointData.spherical(vector(one), vector(two)) : (kind === 'slide' ? RAPIER.JointData.prismatic : RAPIER.JointData.revolute)(vector(one), vector(two), vector(axis))
    const to = tree.get(hinge)
    // In the tree, what carries comes first.
    if (to === b) world.createMultibodyJoint(between(onA, onB), held[a], held[b], true)
    if (to === a) world.createMultibodyJoint(between(onB, onA), held[b], held[a], true)
    const beside = to === undefined ? world.createImpulseJoint(between(onA, onB), held[a], held[b], true) : link(a, b, onA, onB, axis)
    if (kind === 'ball') continue
    const joint = new (kind === 'slide' ? RAPIER.PrismaticImpulseJoint : RAPIER.RevoluteImpulseJoint)(world.impulseJoints.raw, world.bodies, beside.handle)
    if (kind === 'link' && stops) {
      const [one, two] = [a, b].map((i) => rotate(own[i].rotation, anySide(hinge.axis)))
      const gone = angleBetween(one, two, axis)
      joint.setLimits(stops[0] - gone, stops[1] - gone)
    }
    joint.configureMotorModel(RAPIER.MotorModel.ForceBased)
    if (kind === 'motor') motors.push({ hinge, joint, axis, angle: 0, goal: 0, told: 0, from: 0, stuck: 0, carries: 0 })
    else if (GRIP[kind]) {
      joint.configureMotorVelocity(0, 1e12)
      joint.setMotorMaxForce(GRIP[kind])
    }
  }
  const ends = works.ends.filter(({ between: [a, b] }) => !isFollowing[a] && !isFollowing[b])
  const alongEnd = ({ between: [a], axis }: (typeof ends)[0]) => rotate(poseOf(held[a]).rotation, rotate(own[a].rotation, axis))
  for (const end of ends) {
    const { between: [a, b], at, stops } = end
    const { handle } = link(a, b, spotOn(a, at[0]), spotOn(b, at[1]), alongEnd(end))
    new RAPIER.PrismaticImpulseJoint(world.impulseJoints.raw, world.bodies, handle).setLimits(...stops)
  }
  function awayFrom(end: (typeof ends)[0]) {
    const [a, b] = end.between.map((i, k) => placed(poseOf(held[i]), spotOn(i, end.at[k])))
    return dot(add(b, a, -1), alongEnd(end))
  }

  /** Teeth push each other along one line. So each pair has a joint that locks only that, and it moves along with where they meet. */
  const rows = drives.map((drive) => ({
    drive,
    joint: link(...drive.between, undefined, undefined, undefined, RAPIER.JointAxesMask.LinX),
    rest: meet({ sides: drive.sides, teeth: teethOf(drive) }).off,
  }))
  function setTeeth() {
    for (const { drive, joint, rest } of rows) {
      const { between, sides } = drive
      const { off, step } = meet({ sides, teeth: teethOf(drive) })
      const gap = Math.max(-0.5, Math.min(0.5, least(off - rest, 1) * step))
      // They push over the whole step, so where they are in the middle of it counts.
      const poses = between.map((i) => ahead(held[i], STEP / 2))
      const { at, dir } = pushOf({ sides, teeth: teethOf(drive, poses) })
      const [one, two] = poses.map((pose, i) => [vector(within(pose, i ? at : add(at, dir, -gap))), quaternion(compose(inverse(pose.rotation), turnBetween([1, 0, 0], dir)))] as const)
      joint.setLocalFrame1(...one)
      joint.setLocalFrame2(...two)
    }
  }

  /** What each motor turns through gears, and how that turns for each radian of the motor. */
  const spins = new Map(motors.map((motor) => {
    const { between: [a, b], motors: [id] } = motor.hinge
    return bodyOf.get(id) === a ? [b, { motor, spin: motor.axis }] : [a, { motor, spin: times(motor.axis, -1) }]
  }))
  /** The racks that these push, and how many millimetres for each radian of the motor. */
  const racks: { motor: (typeof motors)[0]; end: (typeof ends)[0]; by: number }[] = []
  for (const [body, { motor, spin }] of spins) {
    const near = hinges.flatMap(({ between }) => (between.includes(body) ? between : []))
    for (const drive of drives) {
      const [one, two] = drive.between[0] === body ? [0, 1] : [1, 0]
      const to = drive.between[two]
      if (drive.between[one] !== body || spins.has(to)) continue
      const teeth = teethOf(drive)
      const { at, dir } = pushOf({ sides: drive.sides, teeth })
      const speed = dot(cross(spin, add(at, teeth[one].at, -1)), dir)
      const { kind, axis, at: middle } = teeth[two]
      if (kind === 'rack') {
        for (const end of ends)
          if (end.between.includes(to) && end.between.some((i) => i !== to && near.includes(i))) racks.push({ motor, end, by: speed * dot(dir, alongEnd(end)) * (end.between[1] === to ? 1 : -1) })
      } else if (!roots.has(to)) spins.set(to, { motor, spin: times(axis, speed / dot(cross(axis, add(at, middle, -1)), dir)) })
    }
  }
  /** How the wheel of each tread stands against what the tread is on. */
  const standing = () => treads.map(({ wheel, on }) => compose(inverse(poseOf(held[on]).rotation), poseOf(held[wheel]).rotation))
  let stood = standing()
  function runTreads() {
    const now = standing()
    treads.forEach(({ on, radius, floor }, i) => {
      // By how far it turned in the last step. The engine's own speeds are those of a moment, which motors make uneven.
      const [x, y, z, w] = compose(now[i], inverse(stood[i]))
      const spin = rotate(poseOf(held[on]).rotation, times([x, y, z], (2 * Math.sign(w)) / STEP))
      floor.setLinvel(vector(cross(spin, [0, radius, 0])), false)
      floor.setTranslation(vector([0, 0, 0]), false) // so that it never runs out
    })
    stood = now
  }
  function runMotors() {
    for (const motor of motors) {
      const { hinge, joint, axis } = motor
      const wanted = running.get(hinge) ?? 0
      // A rack is far too light to stop a motor at its end, so there it holds by itself.
      const isAtEnd = racks.some(({ motor: m, end, by }) => m === motor && wanted && (end.stops[wanted * by > 0 ? 1 : 0] - awayFrom(end)) / (wanted * by) < SPEED * STEP + SERVO.gives)
      const way = isAtEnd ? 0 : wanted
      const [one, two] = hinge.between.map((i) => poseOf(held[i]).rotation)
      const turned = least(angleBetween(rotate(one, anySide(axis)), rotate(two, anySide(axis)), rotate(one, axis)) - motor.angle)
      motor.angle += turned
      // How long it has got no further the way it is told to turn, which also counts while it trembles at what stops it.
      if (wanted && wanted === motor.told && wanted * (motor.angle - motor.from) < 0.1 * SPEED * STUCK) motor.stuck += STEP
      else [motor.told, motor.from, motor.stuck] = [wanted, motor.angle, 0]
      // It never runs ahead of what it turns by more than its full torque takes. How far ahead it is tells what it carries. While a
      // hand pulls at a part of its robot, one that is off goes on carrying just that, and gives way to the hand.
      const gives = !wanted && rootOf[hinge.between[0]] === grip?.other
      const slack = (HAND.yields / GRIP.motor) * SERVO.gives
      const [low, high] = gives ? [motor.carries - slack, motor.carries + slack] : [-SERVO.gives, SERVO.gives]
      motor.goal = motor.angle + Math.max(low, Math.min(high, motor.goal - motor.angle))
      if (!gives) motor.carries = motor.goal - motor.angle
      joint.setFrameX2(quaternion(compose(turn(axis, -motor.goal), turnBetween([1, 0, 0], axis))))
      // Twice as stiff, as the engine goes by the sine of half the angle. One that is stuck no longer strives for its speed: it pushes
      // on as hard, but would hammer on what stops it.
      joint.configureMotor(0, motor.stuck > STUCK ? 0 : way * SPEED, (2 * GRIP.motor) / SERVO.gives, SERVO.damping)
      joint.setMotorMaxForce(gives ? (GRIP.motor * (Math.abs(motor.carries) + slack)) / SERVO.gives : GRIP.motor)
      motor.goal += way * SPEED * STEP
    }
  }

  /** The weight of a whole robot, or of a part that lies loose, by any of its bodies. */
  const togetherWith = (body: number) => grams.reduce((sum, own, i) => (works.leadOf(i) === works.leadOf(body) ? sum + own : sum), 0)
  /** The heaviest body of the heaviest robot, if there is anything at all. */
  const lead = [...roots].reduce<number | undefined>((most, root) => (most === undefined || togetherWith(root) > togetherWith(most) ? root : most), undefined)
  /**
   * Cables and ropes keep their ends together, with a stop along the line between them.
   * shortcut: that goes straight through whatever is in between. Upgrade once ropes go over pulleys.
   */
  const ties = tethers.flatMap(({ between, at, long }) => {
    const [a, b] = between.map((id) => bodyOf.get(id)!)
    if (a === b || isFollowing[a] || isFollowing[b]) return []
    const marks = [a, b].map((i, k): Mark => ({ body: held[i], at: spotOn(i, at[k]) }))
    const joint = link(a, b, marks[0].at, marks[1].at)
    if (works.leadOf(a) !== works.leadOf(b)) held[togetherWith(a) < togetherWith(b) ? a : b].setLinearDamping(2) // or what hangs on it would swing for far too long
    new RAPIER.PrismaticImpulseJoint(world.impulseJoints.raw, world.bodies, joint.handle).setLimits(0, Math.max(long, distance(placeOf(marks[0]), placeOf(marks[1])))) // one that is too short doesn't pull
    return [{ joint, marks }]
  })
  function setTies() {
    for (const { joint, marks } of ties) {
      const way = add(placeOf(marks[1]), placeOf(marks[0]), -1)
      if (length(way) > 1) joint.setLocalFrame1(vector(marks[0].at), quaternion(compose(inverse(poseOf(marks[0].body).rotation), turnBetween([1, 0, 0], unit(way)))))
    }
  }

  world.forEachCollider((c) => c.setSolverGroups(0xffff_ffff)) // all others push from now on

  held.forEach((body, i) => {
    const isGeared = spins.has(i) || drives.some(({ between }) => between.includes(i))
    if (!isGeared || Math.max(...Object.values(body.principalInertia())) > ROTOR.own) return
    const turned = spins.get(i)
    const extra = turned ? Math.max(ROTOR.least, Math.min(ROTOR.most, ROTOR.own / dot(turned.spin, turned.spin))) : ROTOR.idle
    body.setAdditionalMassProperties(1e-6, body.localCom(), vector([extra, extra, extra]), quaternion(NO_TURN), true)
  })
  chains.take(starts)

  /** Makes springs of some directions of a joint. Each pulls with at most this much, and is damped for what weighs this much. */
  function spring(joint: ImpulseJoint, axes: JointAxis[], most: number, stiff: number, weight: number) {
    // The engine only lets a ball joint set these one direction at a time, so the joint is taken for one.
    const springs = new RAPIER.SphericalImpulseJoint(world.impulseJoints.raw, world.bodies, joint.handle)
    for (const axis of axes) {
      springs.configureMotorModel(axis, RAPIER.MotorModel.ForceBased)
      springs.configureMotorPosition(axis, 0, stiff, 2 * Math.sqrt(stiff * weight))
      springs.setMotorMaxForce(axis, most)
    }
  }
  /** The hand. It is where the pointer is, but never further ahead of the spot it holds than it takes to pull with all its force. */
  const hand = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased())
  /** What the other hand rests on. */
  const table = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
  /** The spot that the hand holds, and the body that the other hand holds meanwhile. */
  let grip: { id: number; at: Vec3; joints: ImpulseJoint[]; other?: number } | null = null
  /**
   * Takes hold of a spot, takes the hand to where the pointer is, and lets go. The heaviest body of a robot takes all of it along,
   * the way it stands, and the hand is strong enough to carry that. Any other part moves on its hinges, while the other hand holds
   * the heaviest body where it is.
   * shortcut: so a robot can't be dragged along or tipped over by its arm. Upgrade with a key that leaves the other hand out.
   */
  function moveHand(hold: Hold | null) {
    if (grip && (!hold || hold.id !== grip.id || distance(hold.at, grip.at) > 1e-6)) {
      for (const joint of grip.joints) world.removeImpulseJoint(joint, true)
      grip = null
    }
    if (!hold) return
    const i = bodyOf.get(hold.id)!
    const spot = placed(poseOf(held[i]), hold.at)
    const gap = distance(hold.to, spot)
    const near = gap > HAND.reach ? add(spot, add(hold.to, spot, -1), HAND.reach / gap) : hold.to
    if (!grip) {
      const { LinX, LinY, LinZ, AngX, AngY, AngZ } = RAPIER.JointAxis
      const root = rootOf[i]
      const isWhole = i === root
      const weight = isWhole ? togetherWith(i) : grams[i]
      const most = isWhole ? Math.max(HAND.force, 2 * GRAVITY * weight) : HAND.force
      hand.setTranslation(vector(near), true)
      hand.setRotation(quaternion(poseOf(held[i]).rotation), true)
      const joint = world.createImpulseJoint(RAPIER.JointData.generic(vector([0, 0, 0]), vector(hold.at), vector([1, 0, 0]), 0 as JointAxesMask), hand, held[i], true)
      spring(joint, [LinX, LinY, LinZ], most, most / HAND.reach, weight)
      if (isWhole) spring(joint, [AngX, AngY, AngZ], most * HAND.wide, (2 * most * HAND.wide ** 2) / HAND.reach, weight * HAND.wide ** 2) // twice, as for a motor
      grip = { id: hold.id, at: hold.at, joints: [joint] }
      if (!isWhole) {
        // The other hand gives a little up and down. A wheel stands on small balls, and jams unless it can rise by a hair from one to the next.
        const { position, rotation } = poseOf(held[root])
        const all = RAPIER.JointAxesMask
        const other = world.createImpulseJoint(RAPIER.JointData.generic(vector(position), vector([0, 0, 0]), vector([1, 0, 0]), all.LinX | all.LinZ | all.AngX | all.AngY | all.AngZ), table, held[root], true)
        other.setLocalFrame2(vector([0, 0, 0]), quaternion(inverse(rotation)))
        spring(other, [LinY], HAND.force, HAND.force / HAND.reach, togetherWith(root))
        grip.joints.push(other)
        grip.other = root
      }
    }
    hand.setNextKinematicTranslation(vector(near))
  }

  const spots = () => tips.map(placeOf)
  let behind = 0
  let quiet = 0
  let before = spots()

  return {
    motors: works.motors,
    ways: works.ways,
    clicks: works.clicks,
    switchMotor: works.switchMotor,
    /** Whether a motor runs but can't turn what it is on. */
    isStalled: () => motors.some((m) => m.stuck > STUCK),
    /** A spot on a part, for a hand to hold it there. There is none on what only goes around with a chain. */
    spotIn(id: number, at: Vec3): Vec3 | undefined {
      const i = bodyOf.get(id)
      return i === undefined || isFollowing[i] ? undefined : within(poseOf(held[i]), at)
    },
    /** Lets time pass, with a hand pulling the spot it holds to where it is wanted. Returns whether anything still moves. */
    advance(seconds: number, hold: Hold | null = null): boolean {
      // Below 30 frames a second it runs slower instead of falling further behind.
      for (behind = Math.min(behind + seconds, 1 / 30); behind >= STEP - 1e-9; behind -= STEP) {
        moveHand(hold)
        runMotors()
        runTreads()
        setTeeth()
        setTies()
        world.step(events, asked)
        chains.move()
        quiet += STEP
      }
      const now = spots()
      if (hold || running.size || now.some((at, i) => distance(at, before[i]) > STILL)) [before, quiet] = [now, 0]
      return quiet < 1
    },
    /** Where the parts are now, in the order they were given. */
    parts(): PlacedPart[] {
      const poses = held.map(poseOf)
      const onChain = new Map(chains.parts().map((p) => [p.id, p]))
      return model.map((p) => {
        const i = bodyOf.get(p.id)!
        return onChain.get(p.id) ?? follow(starts.get(p.id)!, { position: middles[i], rotation: NO_TURN }, poses[i])
      })
    },
    /** Which body each part is in. What is in one moves as one. */
    bodyOf,
    /**
     * Where the robot is, for a camera to go along with: the middle of its heaviest body.
     * shortcut: of several robots, that is the heaviest only. Upgrade by taking the one whose motors run.
     */
    middle: (): Vec3 => (lead === undefined ? [0, 0, 0] : poseOf(held[lead]).position),
    /** Frees the memory. Nothing else works after this. */
    stop() {
      world.free()
      events.free()
    },
  }
}
