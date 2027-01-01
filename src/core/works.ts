import { anchorAt, tieOf } from './anchors.ts'
import { BALL, createGroups, findBodies, isInside, type Bodies, type Hinge } from './bodies.ts'
import { findMeshes, meet, placeTeeth, TEETH, type Mesh, type Teeth } from './gears.ts'
import type { Part } from './part.ts'
import type { Cable, PlacedPart, Pose } from './project.ts'
import { findJoints, follow, inWorld } from './snap.ts'
import { add, angleBetween, anySide, compose, cross, distance, dot, flatten, least, length, NO_TURN, rotate, turn, turnBetween, unit, type Vec3 } from './vec.ts'

/** How fast motors turn, in radians per second: half a turn, slow enough to follow the gears by eye. */
export const SPEED = Math.PI

/** A chain, belt or tread, and the wheels it turns. */
interface Loop {
  /** `way` is 1 on those it goes around the way its links go on, and -1 where it passes on their other side. */
  wheels: { id: number; teeth: Teeth; way: number }[]
  /** The ids of its links, in order. Only chain has them. */
  links: number[]
  /** The id of what goes around, if it is one part: a tread belt. */
  belt?: number
  /** How much longer a chain is than its way around the wheels, in millimetres. */
  slack: number
}
/** Chain that is this much too long hangs loose under its weight. */
const SLACK = 1

/** Two bodies that turn each other with their teeth, or by what goes around both. */
export interface Drive extends Mesh {
  between: [number, number]
  /** How far off their teeth are when they stand right. */
  rest: number
}

export type Works = ReturnType<typeof findWorks>

const isBelt = (rope?: string): rope is string => !!rope && tieOf(rope) === 'belt'

/** Finds what goes around wheels, so that they turn together. */
function findLoops(parts: PlacedPart[], cables: Cable[], library: Map<string, Part>, { loops, links: following }: Bodies, bodyOf: Map<number, number>): Loop[] {
  const byId = new Map(parts.map((p) => [p.id, p]))
  const joints = findJoints(parts, library).map(({ male, female }) => [male, female].map(([id, own]) => ({ id, end: inWorld(library.get(byId.get(id)!.part)!.connectors[own], byId.get(id)!) })))
  const wheel = (id: number, at: Vec3, axis: Vec3, radius: number, way = 1, count = Math.round(5 * radius), side = anySide(axis)) => ({ id, way, teeth: { kind: 'loop' as const, count, radius, at, axis, side } })

  const next = new Map(following)
  const left = new Set([...next.keys()].filter((id) => loops.has(bodyOf.get(id)!)))
  const chains = [...left].flatMap((first): Loop[] => {
    const links: number[] = []
    for (let id = first; left.delete(id); id = next.get(id)!) links.push(id)
    const wheels = new Map<number, Loop['wheels'][0]>()
    const seated = new Set<number>()
    for (const [a, b] of joints) {
      const [{ id, end }, link] = a.end.lean ? [a, b] : [b, a]
      const nth = links.indexOf(link.id)
      if (!end.lean || nth < 0) continue
      seated.add(link.id)
      if (wheels.has(id)) continue
      const middle = byId.get(id)!.position
      const out = flatten(add(end.at, middle, -1), end.dir)
      const [from, to] = [links[nth], links[(nth + 1) % links.length]].map((id) => byId.get(id)!.position)
      const way = Math.sign(dot(cross(out, add(to, from, -1)), end.dir))
      wheels.set(id, wheel(id, middle, end.dir, length(out), way, Math.round(Math.PI / end.lean), unit(out)))
    }
    const wayAround = (ids: number[]) => ids.reduce((sum, id, i) => sum + distance(byId.get(id)!.position, byId.get(ids.at(i - 1)!)!.position), 0)
    return [{ wheels: [...wheels.values()], links, slack: wayAround(links) - wayAround(links.filter((id) => seated.has(id))) }]
  })
  // The others have no teeth, so theirs are about a millimetre each, and a whole number of them goes around.
  const belts = cables.flatMap(({ ends, rope }): Loop[] => {
    if (!isBelt(rope)) return []
    const on = ends.map(({ part, port }) => ({ part, anchor: anchorAt(byId.get(part), port, rope, library) }))
    return [{ links: [], slack: 0, wheels: on.flatMap(({ part, anchor }) => (anchor ? [wheel(part, anchor.at, anchor.axis, anchor.radius!)] : [])) }]
  })
  // A tread belt is a tire around more than one hub.
  const tires = joints.filter(([, { end }]) => end.kind === 'tire' && end.lean === undefined && end.size !== BALL)
  const treads = [...Map.groupBy(tires, ([, { id }]) => id)].map(([belt, on]): Loop => ({ belt, links: [], slack: 0, wheels: on.map(([{ id, end }]) => wheel(id, end.at, end.dir, end.size! / 2)) }))
  return [...chains, ...belts, ...treads].filter(({ wheels }) => wheels.length > 1)
}

const isAlong = (a: Vec3, b: Vec3) => Math.abs(dot(a, b)) > 0.999

/**
 * The bodies of a robot, all hinges between them, and what turns together. Something `isHeld` as for `findBodies`. The parts are
 * where they are built, and `now` tells where they are: gears turn on nothing and turn each other only where they still are in place.
 * shortcut: so loose gears that weight has moved only lie there. Upgrade by finding anew what they turn on and with, where they lie.
 */
export function findWorks(parts: PlacedPart[], cables: Cable[], library: Map<string, Part>, isHeld: boolean, now = parts) {
  const found = findBodies(parts, library, isHeld, new Set(cables.flatMap(({ ends, rope }) => (isBelt(rope) ? ends.map((e) => e.part) : []))), now)
  const { bodies } = found
  const bodyOf = new Map(bodies.flatMap((body, i) => body.map((p): [number, number] => [p.id, i])))
  const [builtAt, stands] = [parts, now].map((list) => new Map(list.map((p) => [p.id, p])))
  /** Teeth where their part is now. */
  const teethNow = (teeth: Teeth, id: number) => placeTeeth(teeth, follow({ position: [0, 0, 0], rotation: NO_TURN }, builtAt.get(id)!, stands.get(id)!))
  /** How far the teeth of two are from touching, whichever way they pass each other. */
  const gapOf = (mesh: Mesh) => {
    const { spots: [a, b], along } = meet(mesh)
    return length(flatten(add(b, a, -1), along))
  }
  const all = findLoops(parts, cables, library, found, bodyOf)
  const [joined, chained] = [false, true].map((is) => found.hinges.filter(({ between: [a], kind }) => (kind === 'link' && found.loops.has(a)) === is))

  /** What gears turn on that aren't on anything yet, so that they can be tried on their own. A rack slides there. */
  const GROUND = bodies.length
  /** Whether it is only a shaft that is in nothing else, which holds nothing up. */
  const isBare = (i: number) => bodies[i].every((p) => library.get(p.part)!.connectors[0]?.kind === 'shaft') && joined.filter((h) => h.between.includes(i)).length === 1
  const used = new Set(joined.filter((h) => !h.between.some(isBare)).flatMap((h) => h.between))
  const onLoop = new Map(all.flatMap(({ wheels }) => wheels.map(({ id, teeth }) => [id, teeth])))
  const alone = bodies.flatMap((body, i): Hinge[] => {
    const geared = body.find((p) => TEETH[p.part] || onLoop.has(p.id))
    if (!geared || used.has(i)) return []
    const teeth = onLoop.get(geared.id) ?? placeTeeth(TEETH[geared.part][0], geared)
    const { kind, at, axis } = teeth
    const isOnLine = (p: PlacedPart) =>
      library.get(p.part)!.connectors.map((c) => inWorld(c, p)).some((c) => isAlong(c.dir, axis) && length(flatten(add(c.at, at, -1), axis)) < 0.3)
    if (!body.every((p) => p === geared || isOnLine(p))) return []
    // One that sits in a part, like a bevel gear in a differential, turns there and goes along with it.
    const around = parts.find((p) => used.has(bodyOf.get(p.id)!) && isInside(at, p, library) && !findMeshes([p, geared]).length)
    // A rack may have slid along its line.
    const line = teethNow(teeth, geared.id)
    const hasLeft = length(kind === 'rack' ? flatten(add(line.at, at, -1), axis) : add(line.at, at, -1)) > 0.3 || dot(line.axis, axis) < 0.999
    if (!around && (!isHeld || hasLeft)) return []
    return [{ between: [around ? bodyOf.get(around.id)! : GROUND, i], at: [at, at], axis, kind: kind === 'rack' ? 'slide' : 'shaft', stops: null, motors: [] }]
  })

  /** What hangs together, by the hinges alone. */
  const { leadOf, merge } = createGroups(Array.from({ length: GROUND + 1 }, (_, i) => i))
  for (const { between: [a, b] } of [...joined, ...alone]) merge(a, b)
  const areTogether = (some: number[]) => new Set(some.map(leadOf)).size === 1
  // The links of a closed chain only follow its sprockets. Under its weight it has to fit for that, and these have to hang together without it.
  const loops = all.filter(({ wheels, slack }) => {
    const on = wheels.map(({ id }) => bodyOf.get(id)!)
    return isHeld || (slack < SLACK && areTogether(on) && new Set(on).size > 1)
  })
  const following = new Set(loops.flatMap(({ links }) => links.map((id) => bodyOf.get(id)!)))
  const loose = isHeld ? [] : chained.filter(({ between: [a] }) => !following.has(a))
  for (const { between: [a, b] } of loose) merge(a, b)
  const hinges = [...joined, ...alone, ...loose]

  const drives = [
    ...findMeshes(parts)
      .filter((mesh) => Math.abs(gapOf(mesh) - gapOf({ ...mesh, teeth: mesh.teeth.map((t, i) => teethNow(t, mesh.between[i])) as Mesh['teeth'] })) < 0.3)
      .map((mesh) => ({ ...mesh, rest: 0 })),
    ...loops.flatMap(({ wheels: [first, ...others], links }) =>
      others.map((other) => {
        // All that is in a belt turns the same way, whichever way it was put on. Chain can also pass on the other side.
        const isSame = !links.length || first.way * other.way * dot(first.teeth.axis, other.teeth.axis) > 0
        const mesh: Mesh = { teeth: [first.teeth, other.teeth], sides: [1, isSame ? 1 : -1] }
        return { ...mesh, between: [first.id, other.id], rest: meet(mesh).off }
      }),
    ),
  ]
    .map((mesh): Drive => ({ ...mesh, between: mesh.between.map((id) => bodyOf.get(id)!) as Drive['between'] }))
    .filter(({ between: [a, b] }) => a !== b && (isHeld || areTogether([a, b])))

  /** How far along a rack gears can go, from its middle. More racks in a row count as one. */
  const lengthOf = (body: number, { at, axis }: Teeth): [number, number] => {
    const racks = bodies[body].flatMap((p) => (TEETH[p.part] ?? []).map((t) => placeTeeth(t, p))).filter((t) => t.kind === 'rack' && isAlong(t.axis, axis))
    const row = racks.map((t) => ({ away: add(t.at, at, -1), reach: t.reach! })).filter(({ away }) => length(flatten(away, axis)) < 0.3)
    return [Math.min(...row.map((r) => dot(r.away, axis) - r.reach)), Math.max(...row.map((r) => dot(r.away, axis) + r.reach))]
  }
  /** Where rails and racks end: how far the second body can go along the first, in millimetres. */
  const ends: Omit<Hinge & { stops: [number, number] }, 'kind' | 'motors'>[] = [
    ...hinges.flatMap(({ between, at, axis, kind, stops }) => (kind === 'slide' && stops ? [{ between, at, axis, stops }] : [])),
    ...drives.flatMap(({ between: [a, b], teeth: [t, u] }): typeof ends => {
      if (t.kind === 'rack') return [{ between: [a, b], at: [t.at, u.at], axis: t.axis, stops: lengthOf(a, t) }]
      return u.kind === 'rack' ? [{ between: [b, a], at: [u.at, t.at], axis: u.axis, stops: lengthOf(b, u) }] : []
    }),
  ]

  /** Which way each hinge is turned by its motors, if it is. */
  const running = new Map<Hinge, number>()
  /** Whichever way the shaft is in, a motor first turns counterclockwise for who looks at the socket. */
  function firstWay({ motors, axis, between }: Hinge, id = motors[0]) {
    const motor = parts.find((p) => p.id === id)!
    const { dir } = inWorld(library.get(motor.part)!.connectors.find((c) => c.kind === 'socket')!, motor)
    return dot(dir, axis) > 0 === (between[0] === bodyOf.get(id)) ? 1 : -1
  }

  return {
    bodies, bodyOf, hinges, drives, ends, loops, leadOf, running,
    /** Indices of the bodies that are links of a closed chain, also of one that hangs loose. */
    closed: found.loops,
    /** One motor of each hinge that has any. */
    motors: hinges.flatMap((h) => h.motors.slice(0, 1)),
    /** Which way each motor that has a hinge turns its shaft: 1 is counterclockwise for who looks at the socket, -1 clockwise, and 0 is off. */
    ways: () => new Map(hinges.flatMap((h) => h.motors.map((id): [number, number] => [id, running.has(h) ? running.get(h)! * firstWay(h, id) : 0]))),
    /** Runs the hinge that a motor turns, turns it around, and then stops it. Returns whether it has one. */
    switchMotor(id: number): boolean {
      const hinge = hinges.find((h) => h.motors.includes(id))
      if (!hinge) return false
      const first = firstWay(hinge)
      if (running.get(hinge) === -first) running.delete(hinge)
      else running.set(hinge, running.has(hinge) ? -first : first)
      return true
    },
    /** The motors to switch, one after the other, so that all run that run now. */
    clicks: () => [...running].flatMap(([hinge, way]) => hinge.motors.slice(0, 1).flatMap((id) => (way === firstWay(hinge) ? [id] : [id, id]))),
  }
}

/** The place and direction of the line between two wheels. */
function lineOf(a: Teeth, b: Teeth): Pose {
  const flat = turnBetween([0, 0, 1], a.axis)
  return { position: a.at, rotation: compose(turn(a.axis, angleBetween(rotate(flat, [1, 0, 0]), add(b.at, a.at, -1), a.axis)), flat) }
}

/** Where the bar of a chain link is, part of the way to the next one's place. On a sprocket it goes around that. */
function partWay(from: Vec3, to: Vec3, share: number, wheels: Loop['wheels']): Vec3 {
  const on = wheels.find(({ teeth: { at, axis, radius } }) => [from, to].every((bar) => Math.abs(length(flatten(add(bar, at, -1), axis)) - radius) < 0.3))
  if (!on) return add(from, add(to, from, -1), share)
  const { at, axis } = on.teeth
  const [a, b] = [from, to].map((bar) => add(bar, at, -1))
  return add(at, rotate(turn(axis, angleBetween(a, b, axis) * share), a))
}

/** Lets closed chains go around with their sprockets. `teethOf` tells where two of these are now. */
export function runChains(parts: PlacedPart[], { bodies, bodyOf, drives, loops, leadOf }: Works, teethOf: (drive: Drive) => Mesh['teeth']) {
  const byId = new Map(parts.map((p) => [p.id, p]))
  const chains = loops.flatMap(({ wheels, links }) => {
    const drive = drives.find(({ teeth }) => teeth[0] === wheels[0].teeth)
    if (!links.length || !drive) return []
    /** What goes along with a link: its body, and all that hangs on that. */
    const carried = (body: number) => bodies.flatMap((own, i) => (i === body || (leadOf(i) === leadOf(body) && leadOf(i) !== leadOf(drive.between[0])) ? own : []))
    return [{ links: links.map((id) => ({ link: byId.get(id)!, along: carried(bodyOf.get(id)!) })), wheels, drive, start: lineOf(...drive.teeth), at: meet(drive).ends[0].phase, travel: 0 }]
  })

  /** Where the bar of a link is, and which way it lies, once its chain has gone on by so many links. */
  function placeOfLink({ links, wheels }: (typeof chains)[0], i: number, travel: number): Pose {
    const [whole, rest] = [Math.floor(travel), travel - Math.floor(travel)]
    const from = (i: number) => links.at((i + whole) % links.length)!.link
    // Its other end is on the bar of the one before.
    const [last, bar] = [i - 1, i].map((i) => partWay(from(i).position, from(i + 1).position, rest, wheels))
    const [was, is] = [add(from(i).position, from(i - 1).position, -1), add(bar, last, -1)].map(unit)
    return { position: bar, rotation: compose(turnBetween(was, is), from(i).rotation) }
  }

  const chained = {
    /** The ids of all that goes around with a chain. */
    ids: new Set(chains.flatMap(({ links }) => links.flatMap(({ along }) => along.map((p) => p.id)))),
    /** Takes them on by as many links as their first sprocket has turned by teeth. */
    move() {
      for (const chain of chains) {
        const { drive, wheels: [first], at } = chain
        const { phase } = meet({ sides: drive.sides, teeth: teethOf(drive) }).ends[0]
        chain.travel -= first.way * least(phase - at, drive.teeth[0].count)
        chain.at = phase
      }
    },
    /** Takes them to where they are among these parts. Their sprockets can't tell how often they have gone around. */
    take(now: Map<number, Pose>) {
      chained.move()
      for (const chain of chains) {
        const line = lineOf(...teethOf(chain.drive))
        const [{ link }] = chain.links
        const away = (travel: number) => distance(follow(placeOfLink(chain, 0, travel), chain.start, line).position, now.get(link.id)!.position)
        const ways = chain.links.map((_, i) => chain.travel + i * chain.drive.teeth[0].count).map((travel) => ({ travel, off: away(travel) }))
        chain.travel = ways.reduce((a, b) => (b.off < a.off - 0.01 ? b : a)).travel
      }
    },
    /** Where they are now. */
    parts: () =>
      chains.flatMap((chain) => {
        const line = lineOf(...teethOf(chain.drive))
        return chain.links.flatMap(({ link, along }, i) => {
          const pose = placeOfLink(chain, i, chain.travel)
          return along.map((p) => follow(follow(p, link, pose), chain.start, line))
        })
      }),
  }
  return chained
}
