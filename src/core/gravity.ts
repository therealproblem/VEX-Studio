import RAPIER, { type JointAxesMask, type RevoluteImpulseJoint, type RigidBody, type Shape, type World } from '@dimforge/rapier3d-compat'
import { spanAlong } from './blocking.ts'
import { findBodies, GRAVITY, GRIP, isLink, massOf } from './bodies.ts'
import type { Part } from './part.ts'
import type { PlacedPart, Pose } from './project.ts'
import { follow } from './snap.ts'
import { add, compose, distance, dot, flatten, length, mean, NO_TURN, rotate, turn, turnBetween, unit, type Quat, type Vec3 } from './vec.ts'

/** Seconds. */
const STEP = 1 / 120
/** Parts that only touch overlap up to this much in the CAD. */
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
 * apart. A part that fills this much of the box around it counts as that box, which is steadier still.
 */
const APART = { solid: 5, feet: 3 }
const BOXY = 0.8
/** Thinning has to leave this much of a solid. Of a narrow part it can leave nothing. */
const ENOUGH = 0.5
const FOOT = 0.1
/** A light body between heavy ones shakes. It holds still if it is at least this much as hard to tip as they are. */
const STEADY = 0.1
/** What touches what: solids each other, and feet the floor. The first half says what it is, the second what it touches. */
const TOUCHES = { solid: 0x0001_0001, feet: 0x0002_0004, floor: 0x0004_0002 }
/** A cable's cord, in pieces about this long. The mass is a guess, in grams per mm. */
const CORD = { piece: 12, radius: 2, mass: 0.025 }

const vector = ([x, y, z]: Vec3) => ({ x, y, z })
const quaternion = ([x, y, z, w]: Quat) => ({ x, y, z, w })

/** A solid piece of a part, in the part's own coordinates. */
interface Solid extends Pose {
  shape: Shape
}

const pointsIn = (list: ArrayLike<number>) => Array.from({ length: list.length / 3 }, (_, i): Vec3 => [list[i * 3], list[i * 3 + 1], list[i * 3 + 2]])

/** The smallest solid without hollows around these points. */
function wrap(points: Vec3[], world: World): { corners: Vec3[]; volume: number } {
  const wrapped = points.length > 3 && RAPIER.ColliderDesc.convexHull(new Float32Array(points.flat()))
  if (!wrapped) return { corners: [], volume: 0 }
  const probe = world.createCollider(wrapped)
  const found = { corners: pointsIn(probe.vertices()), volume: probe.volume() }
  world.removeCollider(probe, false)
  return found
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

/**
 * A part as solid pieces.
 * shortcut: a U-shaped part counts as filled in, except where chain goes. Upgrade when loose parts have to sit inside others.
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
  const [x, y, z] = add(part.box[1], part.box[0], -1)
  if (!gaps.length && volume > BOXY * x * y * z) return [{ shape: new RAPIER.Cuboid(x / 2, y / 2, z / 2), position: mean(part.box), rotation: NO_TURN }]
  if (!gaps.length) {
    const fewer = wrap(thin(corners, APART.solid), world)
    return solid(fewer.volume > ENOUGH * volume ? fewer.corners : corners)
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

/** A point that moves along with a body. */
interface Mark {
  body: RigidBody
  at: Vec3
}
function placeOf({ body, at }: Mark): Vec3 {
  const [spot, { x, y, z, w }] = [body.translation(), body.rotation()]
  return add([spot.x, spot.y, spot.z], rotate([x, y, z, w], at))
}

/** The cord of a cable between two parts. */
export interface Cord {
  ends: [number, number]
  path: Vec3[]
}

/** The same way, in steps of one length. */
function evenly(path: Vec3[], step: number): Vec3[] {
  const far = path.reduce((sums, p, i) => [...sums, i ? sums[i - 1] + distance(p, path[i - 1]) : 0], [] as number[])
  const count = Math.max(3, Math.round(far.at(-1)! / step))
  return Array.from({ length: count + 1 }, (_, k) => {
    const goal = (far.at(-1)! * k) / count
    const i = Math.max(1, far.findIndex((f) => f >= goal - 1e-6))
    return add(path[i - 1], add(path[i], path[i - 1], -1), (goal - far[i - 1]) / (far[i] - far[i - 1]))
  })
}

/** Cuts off the corners of a way, twice. */
function smooth(path: Vec3[], times = 2): Vec3[] {
  if (!times) return path
  const cut = path.slice(1).flatMap((p, i) => [0.25, 0.75].map((part) => add(path[i], add(p, path[i], -1), part)))
  return smooth([path[0], ...cut, path.at(-1)!], times - 1)
}

/** Lets parts fall onto the floor. What is joined holds together, shafts, pins and chain turn, and cords between parts that can move apart hang loose. */
export async function startGravity(model: PlacedPart[], library: Map<string, Part>, cords: Cord[] = []) {
  await RAPIER.init()
  // Whatever is below the floor would be thrown out of it.
  const lowest = model.reduce((low, p) => Math.min(low, spanAlong(p, library.get(p.part)!, [0, 1, 0])[0]), 0)
  const parts = model.map((p): PlacedPart => ({ ...p, position: add(p.position, [0, -lowest, 0]) }))
  const { bodies, hinges, loops } = findBodies(parts, library)

  const world = new RAPIER.World(vector([0, 0, 0]))
  world.lengthUnit = 10
  world.numSolverIterations = 16
  world.numInternalPgsIterations = 4 // with fewer, a heavy robot that lands on light wheels jumps higher than it fell
  world.maxCcdSubsteps = 0 // nothing is fast enough to need it, and it takes far longer than all the rest
  world.integrationParameters.contact_natural_frequency = 120 // the usual 30 lets chain sink into its sprocket
  const floor = world.createCollider(RAPIER.ColliderDesc.cuboid(1e5, 100, 1e5).setTranslation(0, -100, 0).setFriction(0.8).setCollisionGroups(TOUCHES.floor))

  const hulls = new Map([...new Set(parts.map((p) => p.part))].map((id) => [id, wrap(pointsIn(library.get(id)!.positions), world)]))
  const solids = new Map([...hulls].map(([id, own]) => [id, solidsOf(library.get(id)!, own, world)]))
  /** The outermost point of each body. The middle of a wheel or a swinging arm can stay where it is. */
  const tips: Mark[] = []
  const held = bodies.map((members, i): RigidBody => {
    const origin = members[0].position
    const hasLink = members.some((p) => isLink(library.get(p.part)!))
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(...origin).setGravityScale(loops.has(i) ? TAUT.weight : 1))
    body.setAngularDamping(2) // or wheels rock, and tilted robots sway, for far too long
    if (hasLink) body.setLinearDamping(0.25) // chain is so light that it would never stop swinging
    body.setSoftCcdPrediction(AHEAD)
    // One shape for each kind of part is far faster than one for each part, and still puts the weight where it is.
    for (const [id, same] of Map.groupBy(members, (p) => p.part)) {
      const pieces = same.flatMap((p) =>
        solids.get(id)!.map((s) => ({ shape: s.shape, at: add(add(p.position, origin, -1), rotate(p.rotation, s.position)), turned: compose(p.rotation, s.rotation) })),
      )
      const shape = RAPIER.ColliderDesc.compound(pieces.map((s) => s.shape), pieces.map((s) => vector(s.at)), pieces.map((s) => quaternion(s.turned)))
      world.createCollider(shape.setMass(massOf(library.get(id)!) * same.length).setFriction(hasLink ? 0.2 : 0.5).setCollisionGroups(TOUCHES.solid).setSolverGroups(0), body)
    }
    const outline = members.flatMap((p) => hulls.get(p.part)!.corners.map((v) => add(add(p.position, origin, -1), rotate(p.rotation, v))))
    const feet = thin(wrap(outline, world).corners, APART.feet)
    tips.push({ body, at: feet[0] ?? [0, 0, 0] })
    const stand = RAPIER.ColliderDesc.compound(feet.map(() => new RAPIER.Ball(FOOT)), feet.map(vector), feet.map(() => quaternion(NO_TURN)))
    if (feet.length) world.createCollider(stand.setMass(0).setFriction(hasLink ? 0.2 : 0.5).setCollisionGroups(TOUCHES.feet), body)
    return body
  })

  for (const { between, at, axis, kind, stops } of hinges) {
    const [a, b] = between.map((i) => held[i])
    const [onA, onB] = between.map((i, end) => add(at[end], bodies[i][0].position, -1))
    const spot = kind === 'link' && loops.has(between[1]) ? add(onB, unit(onB), -TAUT.shorter) : onB
    const joint = world.createImpulseJoint(RAPIER.JointData.revolute(vector(onA), vector(spot), vector(axis)), a, b, true) as RevoluteImpulseJoint
    joint.setContactsEnabled(false)
    if (stops) joint.setLimits(...stops)
    if (!GRIP[kind]) continue
    joint.configureMotorModel(RAPIER.MotorModel.ForceBased)
    joint.configureMotorVelocity(0, 1e9)
    joint.setMotorMaxForce(GRIP[kind])
  }

  const bodyOf = new Map(bodies.flatMap((members, i) => members.map((p) => [p.id, i])))
  const areOne = (a: number, b: number) => bodyOf.get(a) === bodyOf.get(b)
  // shortcut: a loose cord only touches the floor, and hangs through parts. Upgrade by letting it touch solids, away from its plugs.
  const ropes = cords.map(({ ends, path }) => {
    if (areOne(...ends)) return []
    const points = evenly(path.map((p) => add(p, [0, -lowest, 0])), CORD.piece)
    // The first and last piece stay on their plugs, so that the cord leaves them straight.
    const joints = points.slice(1, -1)
    const pieces = joints.slice(1).map((b, i) => {
      const [a, middle] = [joints[i], mean([joints[i], b])]
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(...middle).setAngularDamping(5).setLinearDamping(0.5))
      const shape = RAPIER.ColliderDesc.capsule(distance(a, b) / 2, CORD.radius).setRotation(quaternion(turnBetween([0, 1, 0], unit(add(b, a, -1)))))
      world.createCollider(shape.setMass(distance(a, b) * CORD.mass).setCollisionGroups(TOUCHES.feet), body)
      return body
    })
    const row = [held[bodyOf.get(ends[0])!], ...pieces, held[bodyOf.get(ends[1])!]]
    const within = (body: RigidBody, p: Vec3) => add(p, Object.values(body.translation()) as Vec3, -1)
    joints.forEach((p, i) => world.createImpulseJoint(RAPIER.JointData.spherical(vector(within(row[i], p)), vector(within(row[i + 1], p))), row[i], row[i + 1], true).setContactsEnabled(false))
    return points.map((p, i): Mark => {
      const body = row[Math.min(Math.max(i - 1, 0), row.length - 1)]
      return { body, at: within(body, p) }
    })
  })

  // A first step of no length finds what touches, and solids don't push yet. Without it chain is pulled off its teeth before they are felt.
  world.timestep = 1e-9
  world.step()
  world.timestep = STEP
  world.gravity = vector([0, -GRAVITY, 0])

  // Gears mesh and hollow parts count as filled in, so some bodies overlap from the start. They would burst apart, so they never touch.
  const overlapping = new Map<string, [RigidBody, RigidBody]>()
  world.forEachCollider((one) => {
    if (one.handle === floor.handle) return
    world.contactPairsWith(one, (two) => {
      if (two.handle === floor.handle || two.handle < one.handle) return
      const [a, b] = [one.parent()!, two.parent()!]
      world.contactPair(one, two, (touch) => {
        for (let i = 0; i < touch.numContacts(); i++) if (touch.contactDist(i) < -TOUCHING) overlapping.set([a.handle, b.handle].sort().join(), [a, b])
      })
    })
  })
  const nowhere = vector([0, 0, 0])
  for (const [a, b] of overlapping.values()) world.createImpulseJoint(RAPIER.JointData.generic(nowhere, nowhere, vector([1, 0, 0]), 0 as JointAxesMask), a, b, true).setContactsEnabled(false)
  world.forEachCollider((c) => c.setSolverGroups(0xffff_ffff)) // all others push from now on

  // Turning on its hinge stays as easy as it was.
  const inertia = held.map((body) => Math.max(...Object.values(body.principalInertia())))
  held.forEach((body, i) => {
    let [most, across]: [number, Vec3] = [inertia[i], [0, 1, 0]]
    for (const { between, axis, kind } of hinges) {
      const other = kind !== 'link' && between.includes(i) ? inertia[between[0] === i ? between[1] : between[0]] : 0
      if (other > most) [most, across] = [other, axis]
    }
    const extra = most * STEADY - inertia[i]
    if (extra > 0) body.setAdditionalMassProperties(1e-6, body.localCom(), vector([extra, 0, extra]), quaternion(turnBetween([0, 1, 0], across)), true)
  })

  const spots = () => [...tips, ...ropes.flat()].map(placeOf)
  let behind = 0
  let quiet = 0
  let before = spots()

  return {
    /** Lets time pass. Returns whether anything still moves. */
    advance(seconds: number): boolean {
      // Below 10 frames a second it runs slower instead of falling further behind.
      for (behind = Math.min(behind + seconds, 0.1); behind >= STEP; behind -= STEP) {
        world.step()
        quiet += STEP
      }
      const now = spots()
      if (now.some((at, i) => distance(at, before[i]) > STILL)) [before, quiet] = [now, 0]
      return quiet < 1
    },
    /** Where the parts are now, in the order they were given. */
    parts(): PlacedPart[] {
      const poses = held.map((body): Pose => {
        const [at, { x, y, z, w }] = [body.translation(), body.rotation()]
        return { position: [at.x, at.y, at.z], rotation: [x, y, z, w] }
      })
      return model.map((p) => {
        const i = bodyOf.get(p.id)!
        return follow(p, { position: add(bodies[i][0].position, [0, lowest, 0]), rotation: NO_TURN }, poses[i])
      })
    },
    /** The way each cord goes now. One between parts that move as one has none: it moves along with them. */
    paths: () =>
      ropes.map((rope) => {
        const points = rope.map(placeOf)
        return points.length ? smooth(points) : null
      }),
    /** Whether two parts move as one. */
    areOne,
    /** Frees the memory. Nothing else works after this. */
    stop: () => world.free(),
  }
}
