import { holdsOf, layAlong, layCables, waysOf } from './cables.ts'
import type { Part } from './part.ts'
import type { Cable, PlacedPart, Pose } from './project.ts'
import { surfaceOf } from './route.ts'
import { follow } from './snap.ts'
import { add, compose, distance, inverse, length, mean, NO_TURN, rotate, times, type Quat, type Vec3 } from './vec.ts'

/** From the middle of a cord to anything solid, as far as cables are laid from parts. Millimetres, as are all lengths here. */
const ROOM = 4.5
/** From the middle of a cord to the floor. */
const FLOOR = 2
/** Width of a grid cell, and how many there are at most for what moves as one. */
const CELL = 3
const MOST_CELLS = 2_000_000
/** A cord goes straight for this long on either side of what holds it. */
const STRAIGHT = 6
/** Between points that bend a cord. */
const LINK = 5
/** How strongly a cord is drawn to its neat way, pushes back against bending, and gives way to parts, each from 0 to 1, and how often for each hop. */
const [HOME, STIFF, YIELD] = [0.02, 0.3, 0.5]
const ROUNDS = 16
/** Parts move no further than this at once, or they could jump over a cord. */
const HOP = 2.5
const MOST_HOPS = 12
/** The furthest a cord gives way in a hop. In Motion parts can pass through each other, and it would jump from one side to the other. */
const MOST = 3
/** While nothing pushes, it gives way by this much less each time, so that it always comes to rest. It lies still once it moves less than the second. */
const [CALM, STILL] = [0.9, 0.02]
/** Up to this deep in a part, a cord isn't stuck yet. */
const STUCK = 2
/** What moves less than this doesn't push a cord. */
const NUDGE = 0.05

const placed = ({ position, rotation }: Pose, p: Vec3) => add(position, rotate(rotation, p))
const within = ({ position, rotation }: Pose, p: Vec3) => rotate(inverse(rotation), add(p, position, -1))
const mix = (a: Vec3, b: Vec3, share: number) => add(a, add(b, a, -1), share)
/** What takes a thing from one pose to another. */
function between(from: Pose, to: Pose): Pose {
  const rotation = compose(to.rotation, inverse(from.rotation))
  return { rotation, position: add(to.position, rotate(rotation, from.position), -1) }
}
function partWay(a: Pose, b: Pose, share: number): Pose {
  const same = Math.sign(a.rotation.reduce((sum, n, i) => sum + n * b.rotation[i], 0)) || 1
  const mixed = a.rotation.map((n, i) => n * (1 - share) + same * b.rotation[i] * share)
  return { position: mix(a.position, b.position, share), rotation: mixed.map((n) => n / Math.hypot(...mixed)) as Quat }
}

/** The room that things take away from a cord. */
interface Field {
  /** Whether anything could be in the way this close to a spot. */
  isNear(p: Vec3, reach: number): boolean
  /** How deep a spot is, and the way out. Null if it is clear. */
  at(p: Vec3): { deep: number; out: Vec3 } | null
}
const floor: Field = {
  isNear: (p, reach) => p[1] < FLOOR + reach,
  at: (p) => (p[1] < FLOOR ? { deep: FLOOR - p[1], out: [0, 1, 0] } : null),
}
/** The room that a body takes away, by points all over its surface. That includes hollows a cord can't get into. */
function fieldOf(points: Vec3[]): Field {
  const [low, high] = [Math.min, Math.max].map((pick) => [0, 1, 2].map((k) => points.reduce((all, p) => pick(all, p[k]), points[0][k])) as Vec3)
  const room = high.map((n, k) => n - low[k] + 2 * ROOM)
  const cell = Math.max(CELL, Math.cbrt((room[0] * room[1] * room[2]) / MOST_CELLS))
  const from = low.map((n) => n - ROOM - 2 * cell)
  const [nx, ny, nz] = room.map((n) => Math.ceil(n / cell) + 5)
  /** How far each cell is in the way, and below 0 how far it is clear. First the square of how far away the nearest point is, in cells. */
  const deep = new Float32Array(nx * ny * nz).fill((ROOM / cell + 1) ** 2)
  const isSeen = new Uint8Array(deep.length)
  for (const p of points) {
    const [u, v, w] = p.map((n, k) => (n - from[k]) / cell)
    const own = Math.round(u) + nx * (Math.round(v) + ny * Math.round(w))
    if (isSeen[own]) continue // one point in each cell is enough
    isSeen[own] = 1
    const reach = ROOM / cell + 1
    for (let z = Math.ceil(w - reach); z <= w + reach; z++)
      for (let y = Math.ceil(v - reach); y <= v + reach; y++)
        for (let x = Math.ceil(u - reach), at = x + nx * (y + ny * z); x <= u + reach; x++, at++) deep[at] = Math.min(deep[at], (x - u) ** 2 + (y - v) ** 2 + (z - w) ** 2)
  }
  for (let at = 0; at < deep.length; at++) deep[at] = ROOM - Math.sqrt(deep[at]) * cell

  // What is clear and open to the outside. There is room all around, so it doesn't matter that rows of cells run on into the next.
  const isOpen = new Uint8Array(deep.length)
  const sides = [-1, 1].flatMap((n) => [{ x: n, y: 0, z: 0, by: n }, { x: 0, y: n, z: 0, by: n * nx }, { x: 0, y: 0, z: n, by: n * nx * ny }])
  const stack = [0]
  for (let at = stack.pop(); at !== undefined; at = stack.pop())
    for (const { by } of sides) {
      const next = at + by
      if (next < 0 || next >= deep.length || isOpen[next] || deep[next] > 0) continue
      isOpen[next] = 1
      stack.push(next)
    }
  // All else is as deep as it is far to there. Each cell hands on to those around it which open cell it is nearest to.
  const nearest = new Int32Array(deep.length)
  for (let at = 0; at < deep.length; at++) {
    nearest[at] = at
    if (!isOpen[at]) deep[at] = Infinity
  }
  let edge: number[] = []
  for (let at = 0; at < deep.length; at++) if (isOpen[at] && sides.some(({ by }) => isOpen[at + by] === 0)) edge.push(at)
  while (edge.length) {
    const next: number[] = []
    for (const at of edge) {
      const goal = nearest[at]
      const [x, y, z] = [(at % nx) - (goal % nx), (Math.floor(at / nx) % ny) - (Math.floor(goal / nx) % ny), Math.floor(at / (nx * ny)) - Math.floor(goal / (nx * ny))]
      for (const step of sides) {
        const to = at + step.by
        const far = isOpen[to] ? 0 : Math.sqrt((x + step.x) ** 2 + (y + step.y) ** 2 + (z + step.z) ** 2) * cell + deep[goal]
        if (isOpen[to] || far > deep[to] - 1e-3) continue
        deep[to] = far
        nearest[to] = goal
        next.push(to)
      }
    }
    edge = next
  }

  return {
    isNear: (p, reach) => p.every((n, k) => n > low[k] - ROOM - reach && n < high[k] + ROOM + reach),
    at(p) {
      const [x, y, z] = [(p[0] - from[0]) / cell, (p[1] - from[1]) / cell, (p[2] - from[2]) / cell]
      if (!(x >= 0 && y >= 0 && z >= 0 && x < nx - 1 && y < ny - 1 && z < nz - 1)) return null
      const [i, j, k] = [Math.floor(x), Math.floor(y), Math.floor(z)]
      const [u, v, w] = [x - i, y - j, z - k]
      const at = i + nx * (j + ny * k)
      const up = at + nx * ny
      const [a, b, c, d] = [deep[at], deep[at + 1], deep[at + nx], deep[at + nx + 1]]
      const [e, f, g, h] = [deep[up], deep[up + 1], deep[up + nx], deep[up + nx + 1]]
      const [ab, cd, ef, gh] = [a + (b - a) * u, c + (d - c) * u, e + (f - e) * u, g + (h - g) * u]
      const [one, two] = [ab + (cd - ab) * v, ef + (gh - ef) * v]
      if (one + (two - one) * w <= 0) return null
      const [alongOne, alongTwo] = [(b - a) * (1 - v) + (d - c) * v, (f - e) * (1 - v) + (h - g) * v]
      const out: Vec3 = [-(alongOne * (1 - w) + alongTwo * w), -((cd - ab) * (1 - w) + (gh - ef) * w), one - two]
      return { deep: one + (two - one) * w, out: times(out, 1 / Math.max(1e-6, length(out))) }
    },
  }
}

/** How things have moved since the robot was built, by their body. */
type Moved = (body: number) => Pose
/** The floor is in the way like any other body, only that it never moves. */
const GROUND = -1
const NOWHERE: Pose = { position: [0, 0, 0], rotation: NO_TURN }

/**
 * Takes the cables, ropes, belts and bands of a robot along with its parts. A cable is springy and has no weight, so it never swings: it
 * goes its neat way between what holds it, and gives way to whatever part comes in between. It goes by the robot as it is built, and
 * starts with its parts where they are `now` and its cables along `ways`.
 * shortcut: cables can cross each other. Upgrade when robots with many that move look tangled.
 */
export function startCords(model: PlacedPart[], cables: Cable[], library: Map<string, Part>, bodyOf: Map<number, number>, now = model, ways?: Map<number, Vec3[]>) {
  const built = model.filter((p) => library.has(p.part))
  const builtAt = new Map(built.map((p) => [p.id, p]))
  const paths = waysOf(cables.filter((c) => !c.rope), model, library)
  const members = Map.groupBy(paths.size ? built : [], (p) => bodyOf.get(p.id)!)
  const inTheWay = new Map([...members].map(([id, parts]) => [id, fieldOf(parts.flatMap((p) => surfaceOf(library.get(p.part)!).map((own) => placed(p, own))))]))
  inTheWay.set(GROUND, floor)
  function movedAt(parts: PlacedPart[]): Moved {
    const at = new Map(parts.map((p) => [p.id, p]))
    const moved = new Map([...members].map(([id, [lead]]) => [id, between(lead, at.get(lead.id)!)]))
    return (body) => moved.get(body) ?? NOWHERE
  }
  /** The same as seen from one of them, so that a cable doesn't notice where its robot goes. */
  const seenFrom = (base: number, moved: Moved): Moved => (body) => {
    const [from, to] = [moved(base), moved(body)]
    return { position: within(from, to.position), rotation: compose(inverse(from.rotation), to.rotation) }
  }
  let moved = movedAt(now)

  /** A stretch of cable from one thing that holds it to the next. It goes by the first. With `way` it doesn't lie on its neat way now, but there. */
  function stretch(path: Vec3[], base: number, other: number, way?: Vec3[]) {
    const far = path.reduce((sums, p, i) => [...sums, i ? sums[i - 1] + distance(p, path[i - 1]) : 0], [] as number[])
    const long = far.at(-1)!
    const straight = Math.min(STRAIGHT, long / 4)
    /** How far each point is from the first hold to the second. That starts and ends gently, or the cord would have a corner at each. */
    const shares = far.map((n) => Math.min(1, Math.max(0, (n - straight) / (long - 2 * straight)))).map((s) => s * s * (3 - 2 * s))
    const isFree = shares.map((share) => share > 0 && share < 1)
    const free = path.flatMap((_, i) => (isFree[i] ? [i] : []))
    const stride = Math.max(1, Math.round((LINK * (path.length - 1)) / long))
    const links = [4 * stride, 3 * stride, 2 * stride, stride, ...(stride > 1 ? [1] : [])].flatMap((span, nth) =>
      path.slice(0, -span).map((p, i) => ({ i, k: i + span, apart: distance(p, path[i + span]), firm: nth < 3 ? STIFF : 1 })).filter(({ i, k }) => isFree[i] || isFree[k]),
    )
    /** How deep each point is in something as it is built. It may stay that deep. */
    const deep = path.map((p, i) => (isFree[i] ? Math.max(0, ...[...inTheWay.values()].map((field) => field.at(p)?.deep ?? 0)) : 0))
    const homeAt = (seen: Moved) => (base === other ? path : path.map((p, i) => (shares[i] ? mix(p, placed(seen(other), p), shares[i]) : p)))

    let seen = seenFrom(base, moved)
    let home = homeAt(seen)
    let points = way?.map((p) => within(moved(base), p)) ?? home
    let [isAtHome, isLost, isStill, most] = [!way && base === other, false, false, MOST]

    return {
      /** Whether it lies along what holds it as it did when it was built. */
      isAtHome: () => isAtHome,
      isStill: () => isStill,
      way: () => points.map((p) => placed(moved(base), p)),
      /** Gives way to where things are now. */
      settle() {
        const next = seenFrom(base, moved)
        const middle = mean(points)
        const reach = Math.max(...points.map((p) => distance(p, middle))) + HOP
        const near = [...inTheWay].flatMap(([id, field]) => {
          const [from, to] = [seen(id), next(id)]
          if (![from, to].some((pose) => field.isNear(within(pose, middle), reach))) return []
          return [{ field, from, to, gone: Math.max(...points.map((p) => distance(placed(to, within(from, p)), p))) }]
        })
        const gone = Math.max(0, ...near.map((n) => n.gone))
        const isPushed = gone > NUDGE
        if (!isPushed && isStill) return
        if (isPushed) most = MOST
        else if (!isLost) most *= CALM

        const p = [...points]
        const hops = Math.min(MOST_HOPS, Math.max(1, Math.ceil(gone / HOP)))
        for (let hop = 1; hop <= hops; hop++) {
          const poses = near.map(({ field, from, to }) => ({ field, pose: partWay(from, to, hop / hops) }))
          const before = home
          home = homeAt((body) => partWay(seen(body), next(body), hop / hops))
          home.forEach((h, i) => (p[i] = isFree[i] ? add(p[i], add(h, before[i], -1)) : h))
          const start = [...p]
          const touching = free.map((i) => ({ i, by: poses.filter(({ field, pose }) => field.isNear(within(pose, p[i]), HOP)) }))
          const depthOf = (spot: Vec3, i: number, by = poses) => Math.max(0, ...by.map(({ field, pose }) => (field.at(within(pose, spot))?.deep ?? 0) - deep[i]))
          if (isAtHome && !touching.some(({ i, by }) => depthOf(p[i], i, by))) continue
          isAtHome = false

          if (isLost) for (const i of free) p[i] = home[i]
          else
            for (let round = 0; round < ROUNDS; round++) {
              for (const i of free) p[i] = mix(p[i], home[i], HOME)
              for (const { i, k, apart, firm } of links) {
                const step = add(p[k], p[i], -1)
                const long = Math.max(1e-6, length(step))
                const by = times(step, (((long - apart) / long) * firm) / (isFree[i] && isFree[k] ? 2 : 1))
                if (isFree[i]) p[i] = add(p[i], by)
                if (isFree[k]) p[k] = add(p[k], by, -1)
              }
              for (const { i, by } of touching)
                for (const { field, pose } of by) {
                  const found = field.at(within(pose, p[i]))
                  if (found && found.deep > deep[i]) p[i] = add(p[i], rotate(pose.rotation, found.out), YIELD * (found.deep - deep[i]))
                }
            }
          let isLate = false
          const limit = isLost ? MOST : most // on its way home it never stops halfway
          for (const i of free) {
            const far = distance(p[i], start[i])
            if (far > limit) [p[i], isLate] = [mix(start[i], p[i], limit / far), true]
          }
          // One that is stuck goes back to its neat way through whatever is there, if that is clearer, and stays on it until it is clear.
          const stuckOn = (way: Vec3[]) => free.reduce((sum, i) => sum + Math.max(0, depthOf(way[i], i) - STUCK), 0)
          const stuck = isLost ? 0 : stuckOn(p)
          isLost = isLost ? isLate || stuckOn(home) > 0 : stuck > 0 && stuck > stuckOn(home)
        }
        isStill = free.every((i) => distance(p[i], points[i]) < STILL)
        if (base === other && isStill && !isLost && free.every((i) => distance(p[i], path[i]) < NUDGE)) isAtHome = true
        points = isAtHome ? path : p
        seen = next
      },
    }
  }

  const cords = cables.flatMap((cable) => {
    const path = paths.get(cable.id)
    if (!path) return []
    const holds = holdsOf(cable, path, built).map(({ part, i }) => ({ body: bodyOf.get(part)!, i }))
    const stretches = holds.slice(1).flatMap((to, k) => {
      const from = holds[k]
      return to.i > from.i ? [stretch(path.slice(from.i, to.i + 1), from.body, to.body, ways?.get(cable.id)?.slice(from.i, to.i + 1))] : []
    })
    return [{ cable, path, stretches, isOne: holds.every(({ body }) => body === holds[0].body), twist: 0 }]
  })
  const wayOf = ({ stretches }: (typeof cords)[0]) => stretches.flatMap((s, k) => (k ? s.way().slice(1) : s.way()))

  return {
    /** Takes the cables along to where the parts are now. Returns whether any still moves. */
    move(parts: PlacedPart[]): boolean {
      if (!cords.length) return false
      moved = movedAt(parts)
      const all = cords.flatMap((c) => c.stretches)
      for (const s of all) s.settle()
      return all.some((s) => !s.isStill())
    },
    /** The way each cable goes now, by its id. */
    ways: () => new Map(cords.map((c) => [c.cable.id, wayOf(c)])),
    /** All of them, ready to draw between these parts. */
    parts(now: PlacedPart[]): PlacedPart[] {
      const at = new Map(now.map((p) => [p.id, p]))
      return [
        ...cords.map((c) => {
          const isAsBuilt = c.isOne && c.stretches.every((s) => s.isAtHome())
          const { drawn, twist } = isAsBuilt ? layAlong(c.cable, c.path, builtAt, library, c.twist) : layAlong(c.cable, wayOf(c), at, library, c.twist)
          c.twist = twist
          const lead = c.cable.ends[0].part
          return isAsBuilt ? follow(drawn, builtAt.get(lead)!, at.get(lead)!) : drawn
        }),
        ...layCables(cables.filter((c) => c.rope), now, model, library), // these stretch or hang between what they are on
      ]
    },
  }
}
