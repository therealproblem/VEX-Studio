import { anchorAt } from './anchors.ts'
import { around, loopOf, snagOf, wrap, type Snag } from './loops.ts'
import type { Part } from './part.ts'
import type { Bend, Cable, PlacedPart, PortRef, Pose, Step } from './project.ts'
import { CORD_RADIUS, hangRope, isRope, RING, ropeLength, type Anchor } from './ropes.ts'
import { createRouter, goThrough, TIGHTEST, tightest, type Router, type Stop } from './route.ts'
import { follow } from './snap.ts'
import { addedIn, builtBy } from './steps.ts'
import { add, angleBetween, anySide, cross, distance, flatten, inverse, least, length, NO_TURN, rotate, tidy, times, turn, unit, type Vec3 } from './vec.ts'

/** VEX's model of a cable. Its plugs are used as they are, but its cord is stiff, so that is drawn anew for each cable. */
export const CABLE = '228-2780'
export const BRAIN = '228-2540'
/** The lengths VEX sells, in millimetres, by part number. */
const SIZES = new Map([[200, '228-2780-001'], [300, '228-2780-002'], [400, '228-2780-003'], [600, '228-2780-004']])
export const LENGTHS = [...SIZES.keys()]

/** A socket for a plug. `at` is the middle of its back wall, on the side with the contacts. */
export interface Port {
  at: Vec3
  /** The way the cable leaves. */
  out: Vec3
  /** From the contacts to the latch. */
  up: Vec3
}

const port = (at: Vec3, out: Vec3, up: Vec3): Port => ({ at, out, up })
const [LEFT, RIGHT, UP, DOWN, FRONT, BACK]: Vec3[] = [[-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]

/** Measured in the CAD. Saved cables count on the order, so new ports go last. */
const PORTS: Record<string, Port[]> = {
  [BRAIN]: [FRONT, BACK].flatMap((side) => [-35, -21, -7, 7, 21, 35].map((x) => port([x, 7, side[2] * 24.2], side, UP))),
  '228-2560': [port([-15.78, -41.45, 0], LEFT, UP)], // Smart Motor
  '228-3010': [port([-12.55, 7.55, 12.8], FRONT, UP)], // Touch LED
  '228-3011': [port([-25.25, 13.65, 12.8], FRONT, UP)], // Distance Sensor
  '228-3012': [port([0, 3.2, -6.3], FRONT, UP)], // Color Sensor
  '228-3014': [port([-12.55, -7.55, 12.8], FRONT, DOWN)], // Gyro Sensor
  '228-2677': [port([0, 3.58, -0.35], BACK, UP)], // Bumper Switch
  '228-7722-000': [port([13.1, 13.35, -17.05], RIGHT, FRONT)], // Pneumatic Control Unit
}
export const portsOf = (part: string): Port[] => PORTS[part] ?? []

/** The middle of the opening in parts that hold a cable against what they are on, the way through, and the outside of what closes it. Measured in the CAD. */
const OPENINGS: Record<string, Required<Stop> & { top: Vec3 }> = {
  '228-2500-158': { at: [0, 0.1, 0], along: FRONT, top: [0, 6.5, 0] }, // Cable Anchor
}

/** Where a cable can be pulled into a part that holds it. `spot` is in the opening, and `top` on the outside, where it can be seen. */
export const openingsIn = (parts: PlacedPart[]): (Bend & { spot: Vec3; top: Vec3 })[] =>
  parts.flatMap((p) => {
    const opening = OPENINGS[p.part]
    if (!opening) return []
    const [spot, top] = [opening.at, opening.top].map((at) => add(p.position, rotate(p.rotation, at)))
    return [{ part: p.id, at: opening.at, spot, top }]
  })

/** A spot in space, tied to a part. */
export const bendAt = (spot: Vec3, { id, position, rotation }: PlacedPart): Bend => ({ part: id, at: tidy(rotate(inverse(rotation), add(spot, position, -1))) })

/** Grabbing a cable this close to a spot it was pulled to takes that spot along. */
const GRAB = 12

/** The parts that hold a cable, each with how far along its way: its plugs, and in between what it has to pass. */
export function holdsOf({ ends, bends = [] }: Cable, way: Vec3[], parts: PlacedPart[]): { part: number; i: number }[] {
  let at = 0
  const passed = bends.flatMap((bend) => {
    const placed = parts.find((p) => p.id === bend.part)
    if (!placed) return []
    const spot = add(placed.position, rotate(placed.rotation, bend.at))
    for (let i = at; i < way.length; i++) if (distance(way[i], spot) < distance(way[at], spot)) at = i
    return [{ part: bend.part, i: at }]
  })
  return [{ part: ends[0].part, i: 0 }, ...passed, { part: ends[1].part, i: way.length - 1 }]
}

/** What a cable does on either side of the point where it is grabbed: the bends it keeps, and which part the nearest end is plugged into. */
export function grabAt({ bends = [], ends }: Cable, route: Vec3[], at: Vec3, parts: PlacedPart[]) {
  const nearest = (p: Vec3) => route.reduce((best, q, i) => (distance(p, q) < distance(p, route[best]) ? i : best), 0)
  const here = nearest(at)
  const byId = new Map(parts.map((p) => [p.id, p]))
  const kept = bends.flatMap((bend) => {
    const { position, rotation } = byId.get(bend.part)!
    const spot = add(position, rotate(rotation, bend.at))
    return distance(spot, at) > GRAB ? [{ bend, isBefore: nearest(spot) < here }] : []
  })
  const [before, after] = [true, false].map((is) => kept.filter((k) => k.isBefore === is).map((k) => k.bend))
  return { before, after, end: ends[here < route.length / 2 ? 0 : 1].part }
}

/** Grabbing a cable this close to a port takes hold of its plug. The plug itself is out of sight in the port. */
const HANDLE = 25

/** Which end of a cable is grabbed at this point, if any. */
export function endAt(route: Vec3[], at: Vec3): 0 | 1 | null {
  const [first, last] = [distance(at, route[0]), distance(at, route.at(-1)!)]
  return Math.min(first, last) > HANDLE ? null : first <= last ? 0 : 1
}

/** Cables that share an opening lie this far apart, which is as thick as they are. */
const BESIDE = 2.4

/** The places a cable has to pass, in world space. */
function stopsOf(cable: Cable, cables: Cable[], parts: Map<number, PlacedPart>): Stop[] {
  return (cable.bends ?? []).flatMap(({ part, at }): Stop[] => {
    const placed = parts.get(part)
    if (!placed) return []
    const { position, rotation } = placed
    const opening = OPENINGS[placed.part]
    if (!opening || distance(opening.at, at) > 0.01) return [{ at: add(position, rotate(rotation, at)) }]
    const sharing = cables.filter((c) => c.bends?.some((b) => b.part === part && distance(opening.at, b.at) <= 0.01))
    const own = add(at, cross(UP, opening.along), (sharing.indexOf(cable) - (sharing.length - 1) / 2) * BESIDE)
    return [{ at: add(position, rotate(rotation, own)), along: rotate(rotation, opening.along) }]
  })
}

const inWorld = ({ at, out, up }: Port, { position, rotation }: Pose): Port => ({
  at: add(position, rotate(rotation, at)),
  out: rotate(rotation, out),
  up: rotate(rotation, up),
})

export const samePort = (a: PortRef, b: PortRef) => a.part === b.part && a.port === b.port

/** How far a port is from its back wall to its opening. */
const DEPTH = 13.8

/** Every port a cable can still go in, with the middle of its opening. With `from`, only those its other end fits: a cable joins the brain to something else. */
export function openPorts(parts: PlacedPart[], cables: Cable[], from: PortRef | null): (PortRef & { at: Vec3 })[] {
  const used = cables.flatMap((c) => (c.rope ? [] : c.ends))
  const start = from && parts.find((p) => p.id === from.part)
  return parts
    .filter((p) => !start || (p.part === BRAIN) !== (start.part === BRAIN))
    .flatMap((p) =>
      portsOf(p.part).map((own, port) => {
        const { at, out, up } = inWorld(own, p)
        return { part: p.id, port, at: add(add(at, out, DEPTH), up, 3.5) }
      }),
    )
    .filter((spot) => !used.some((end) => samePort(end, spot)))
}

// ---- Shape. In VEX's models the first plug points along -x, with its latch towards +z. A rope's rings are its plugs.

interface Make {
  /** The point of the plug that goes to a port's `at`. */
  front: Vec3
  /** The first plug's side of the model is below this x. */
  plugTo: number
  /** Where the cord starts inside the plug and where it comes out, measured from `front`. */
  start: number
  exit: number
  up: number
  /** The cord is a flat ribbon with round edges. Half the width of the flat part, or 0 if it is round. */
  edge: number
  flat: number
}
const SMART: Make = { front: [-6.45, 2.2, -3.05], plugTo: 20, start: 6.45, exit: 13.2, up: 3.05, edge: 1.2, flat: 2.2 }
const makeOf = ({ id, connectors: [ring] }: Part): Make =>
  isRope(id) ? { front: ring.at, plugTo: ring.at[0] + RING + 1, start: RING - 1, exit: RING, up: 0, edge: CORD_RADIUS, flat: 0 } : SMART

/** Points around the cord: which way they face, and which side of the flat part they are on. */
const SECTION = Array.from({ length: 14 }, (_, i): [number, number, number] => {
  const isRight = i < 7
  const angle = ((i % 7) / 6 - 0.5 + (isRight ? 0 : 1)) * Math.PI
  return [Math.cos(angle), Math.sin(angle), isRight ? 1 : -1]
})
const BENDS = 48

type Shape = Pick<Part, 'positions' | 'normals' | 'indices' | 'colors'>

const plugs = new WeakMap<Part, { color: Vec3; corners: number[] }[]>()
/** The corners of the first plug's triangles, by colour. In VEX's cable the cord comes first. */
function plugOf(cable: Part, { plugTo }: Make): { color: Vec3; corners: number[] }[] {
  const known = plugs.get(cable)
  if (known) return known
  const isPlug = (corner: number) => cable.positions[corner * 3] < plugTo
  const found = cable.colors.slice(isRope(cable.id) ? 0 : 1).map(({ start, count, color }) => {
    const triangles = Array.from({ length: count / 3 }, (_, i) => cable.indices.slice(start + i * 3, start + i * 3 + 3))
    return { color, corners: triangles.filter((t) => t.every(isPlug)).flat() }
  })
  plugs.set(cable, found)
  return found
}

function addPlug(shape: Shape, cable: Part, make: Make, { at, out, up }: Port) {
  const side = cross(up, out)
  const place = ([x, y, z]: Vec3) => add(add(times(out, x), side, y), up, z)
  const moved = new Map<number, number>()
  const vertex = (i: number) => {
    const known = moved.get(i)
    if (known !== undefined) return known
    const next = shape.positions.length / 3
    const read = (list: number[]) => list.slice(i * 3, i * 3 + 3) as Vec3
    shape.positions.push(...add(at, place(add(read(cable.positions), make.front, -1))))
    shape.normals.push(...place(read(cable.normals)))
    moved.set(i, next)
    return next
  }
  for (const { color, corners } of plugOf(cable, make)) {
    if (!corners.length) continue
    shape.colors.push({ start: shape.indices.length, count: corners.length, color })
    for (const i of corners) shape.indices.push(vertex(i))
  }
}

/** The point this far out from the back of a port, in the middle of the cord. */
const along = ({ at, out, up }: Port, distance: number, make = SMART) => add(add(at, up, make.up), out, distance)

/** A smooth way from where the cord leaves one plug to the other, if nothing is in between. */
function curveOf(ends: [Port, Port]): Vec3[] {
  const [a, b] = ends.map((end) => along(end, SMART.exit))
  const reach = 15 + 0.35 * length(add(a, b, -1))
  const [bendA, bendB] = [add(a, ends[0].out, reach), add(b, ends[1].out, reach)]
  return Array.from({ length: BENDS + 1 }, (_, i) => {
    const [t, s] = [i / BENDS, 1 - i / BENDS]
    return add(add(add(times(a, s ** 3), bendA, 3 * s * s * t), bendB, 3 * s * t * t), b, t ** 3)
  })
}

/** This close to a plug, the cord always touches the part that the port is in. */
const AT_PLUG = 9

/** A smooth way that goes past the stops and around whatever is in between. */
function routeOf(ends: [Port, Port], stops: Stop[], router: Router): Vec3[] {
  const [a, b] = ends.map((end) => along(end, SMART.exit))
  const curve = curveOf(ends)
  const isClear = !stops.length && router.isClear(curve.filter((p) => distance(p, a) > AT_PLUG && distance(p, b) > AT_PLUG))
  const route = isClear && tightest(curve) > TIGHTEST ? curve : router.find(a, ends[0].out, b, ends[1].out, stops)
  router.lay(route)
  return route
}

/** Adds a cord along this path. It is wide towards `sides`, and with `isClosed` its ends meet. */
function addSkin(shape: Shape, path: Vec3[], ways: Vec3[], sides: Vec3[], { edge, flat }: Pick<Make, 'edge' | 'flat'>, color: Vec3, isClosed = false) {
  const first = shape.positions.length / 3
  const start = shape.indices.length
  path.forEach((at, i) => {
    const up = cross(ways[i], sides[i])
    for (const [x, y, half] of SECTION) {
      const normal = add(times(sides[i], x), up, y)
      shape.positions.push(...add(add(at, sides[i], half * flat), normal, edge))
      shape.normals.push(...normal)
    }
  })
  const size = SECTION.length
  for (let i = 0; i < path.length - (isClosed ? 0 : 1); i++)
    for (let k = 0; k < size; k++) {
      const [a, b] = [i * size + k, i * size + ((k + 1) % size)].map((n) => first + n)
      const [nextA, nextB] = [a, b].map((n) => (i === path.length - 1 ? n - i * size : n + size))
      shape.indices.push(a, b, nextB, a, nextB, nextA)
    }
  shape.colors.push({ start, count: shape.indices.length - start, color })
}

/** How a cord lies along its way: which way it goes at each point and where its wide side is, without any twist, and how much twist it needs to lie right in the other plug. */
function lie(make: Make, ends: [Port, Port], route: Vec3[]) {
  const path = [along(ends[0], make.start, make), ...route, along(ends[1], make.start, make)]
  const last = path.length - 1
  const ways: Vec3[] = []
  const sides: Vec3[] = []
  path.forEach((_, i) => {
    const step = add(path[Math.min(i + 1, last)], path[Math.max(i - 1, 0)], -1)
    ways.push(length(step) > 1e-6 ? unit(step) : ways[i - 1])
    sides.push(unit(flatten(sides[i - 1] ?? cross(ends[0].up, ends[0].out), ways[i])))
  })
  return { path, ways, sides, needs: angleBetween(sides[last], cross(ends[1].up, ends[1].out), ways[last]) }
}

/** Adds a cord with its twist spread over the whole of it. */
function addCord(shape: Shape, make: Make, { path, ways, sides }: ReturnType<typeof lie>, twist: number, color: Vec3) {
  addSkin(shape, path, ways, sides.map((side, i) => rotate(turn(ways[i], twist * (i / (path.length - 1))), side)), make, color)
}

/** A cable is drawn like a part, but with a shape of its own that lasts until something it is plugged into moves. */
const PREFIX = 'cable '
export const isCableShape = (part: string) => part.startsWith(PREFIX)

/** Which part a cable is drawn from. */
const partOf = ({ rope }: Cable) => rope ?? CABLE

/** Where both ends of a rope, belt or band go, or null if one is missing. */
function anchorsFor({ ends, rope }: Cable, parts: Map<number, PlacedPart>, library: Map<string, Part>): [Anchor, Anchor] | null {
  const [a, b] = ends.map((end) => anchorAt(parts.get(end.part), end.port, rope!, library))
  return a && b ? [a, b] : null
}

/** Where both ends of a cable go, or null if one is missing. */
function portsFor({ ends }: Cable, parts: Map<number, PlacedPart>, library: Map<string, Part>): [Port, Port] | null {
  const ports = ends.flatMap((end) => {
    const placed = parts.get(end.part)
    return placed && library.has(placed.part) ? [inWorld(portsOf(placed.part)[end.port], placed)] : []
  })
  return ports.length === 2 ? (ports as [Port, Port]) : null
}

/** Where both ends of a rope go if its cord goes this way. A ring lies across its pin and points at the cord. */
function ringsFor(cable: Cable, route: Vec3[], parts: Map<number, PlacedPart>, library: Map<string, Part>): [Port, Port] {
  const [a, b] = anchorsFor(cable, parts, library)!
  const ring = ({ at, axis }: Anchor, exit: Vec3) => port(at, unit(flatten(add(exit, at, -1), axis)), axis)
  return [ring(a, route[0]), ring(b, route.at(-1)!)]
}

interface Route {
  /** Where its ends are. No other cable has the same. */
  ends: string
  /** Everything its way depends on, apart from the parts around it. */
  key: string
  route: Vec3[]
  /** Whether it goes through a part, once that has been looked at. */
  isBlocked?: boolean
}

/** The routes last worked out for a model. Cables are laid in order, so one that changes only affects those after it. */
const laid = new WeakMap<PlacedPart[], { router: Router; routes: Route[] }>()

/** The route of each cable that has both ends in the finished model, by where its ends are. */
function routesIn(model: PlacedPart[], cables: Cable[], library: Map<string, Part>): Map<string, Route> {
  const byId = new Map(model.map((p) => [p.id, p]))
  const wanted = cables.flatMap((c) => {
    const ports = c.rope ? null : portsFor(c, byId, library)
    if (!ports) return []
    const stops = stopsOf(c, cables, byId)
    return [{ ends: JSON.stringify(ports), key: JSON.stringify([ports, stops]), ports, stops }]
  })
  if (!wanted.length) return new Map()
  const known = laid.get(model) ?? { router: createRouter(model, library), routes: [] }
  laid.set(model, known)
  const changed = known.routes.findIndex(({ key }, i) => key !== wanted[i]?.key)
  if (changed >= 0) {
    known.routes.length = changed
    known.router.clear()
    for (const { route } of known.routes) known.router.lay(route)
  }
  for (const { ends, key, ports, stops } of wanted.slice(known.routes.length)) known.routes.push({ ends, key, route: routeOf(ports, stops, known.router) })
  return new Map(known.routes.map((r) => [r.ends, r]))
}

/** The way of a cable whose ends, and the parts it was pulled to, all moved as one from where they are in the model. Undefined if they didn't. */
function movedRoute(cable: Cable, parts: Map<number, PlacedPart>, model: Map<number, PlacedPart>, routes: Map<string, Route>, library: Map<string, Part>): Vec3[] | undefined {
  const ports = portsFor(cable, model, library)
  const route = ports && routes.get(JSON.stringify(ports))?.route
  if (!route) return
  const held = [...cable.ends, ...(cable.bends ?? [])].map(({ part }) => [model.get(part), parts.get(part)])
  const [from, to] = held[0]
  const isAsOne = held.every(([was, is]) => {
    if (!was || !is) return false
    const moved = follow(was, from!, to!)
    const spin = moved.rotation.reduce((sum, n, i) => sum + n * is.rotation[i], 0) // 1 or -1 if they are turned the same
    return distance(moved.position, is.position) < 0.01 && Math.abs(spin) > 1 - 1e-6
  })
  return isAsOne ? route.map((at) => follow({ position: at, rotation: NO_TURN }, from!, to!).position) : undefined
}

/**
 * Cables ready to draw between these parts. Their shapes go in the library. Cables with an end missing are left out.
 * They go around the parts of the finished model, so that a cable looks the same in every step, and keeps its way
 * while all it is held by is carried. With only one end carried, it hangs loose until that is put down.
 */
export function layCables(cables: Cable[] = [], parts: PlacedPart[], model: PlacedPart[], library: Map<string, Part>): PlacedPart[] {
  const loaded = cables.filter((c) => library.has(partOf(c)))
  if (!loaded.length) return []
  const byId = new Map(parts.map((p) => [p.id, p]))
  const inModel = new Map(model.map((p) => [p.id, p]))
  const routes = routesIn(model, loaded, library)
  return loaded.flatMap((c) => {
    if (c.rope) {
      const ends = anchorsFor(c, byId, library)
      if (!ends) return []
      return [loopOf(c.rope) ? drawLoop(c, ends, library) : layAlong(c, hangRope(ends, ropeLength(library.get(c.rope)!)), byId, library).drawn]
    }
    const ports = portsFor(c, byId, library)
    if (!ports) return []
    return [draw(c, ports, routes.get(JSON.stringify(ports))?.route ?? movedRoute(c, byId, inModel, routes, library) ?? curveOf(ports), library).drawn]
  })
}

/** A cable that goes this way between these parts, ready to draw, and how far it is twisted. It twists on from how far it was before, or it would flip over while it moves. */
export const layAlong = (cable: Cable, route: Vec3[], parts: Map<number, PlacedPart>, library: Map<string, Part>, before = 0) =>
  draw(cable, cable.rope ? ringsFor(cable, route, parts, library) : portsFor(cable, parts, library)!, route, library, before)

function draw(cable: Cable, ports: [Port, Port], route: Vec3[], library: Map<string, Part>, before = 0): { drawn: PlacedPart; twist: number } {
  const { id } = cable
  const own = library.get(partOf(cable))!
  const cord = lie(makeOf(own), ports, route)
  // Either way round fits a plug, so on its own it never twists by more than a quarter turn.
  const twist = before + least(cord.needs - before, Math.PI)
  const key = `${PREFIX}${id} ${cable.rope ?? ''}${JSON.stringify([ports, route.map((p) => p.map(Math.round)), Math.round((twist - cord.needs) / Math.PI)])}`
  if (!library.has(key)) library.set(key, shapeOf(key, own, ports, cord, twist))
  return { drawn: { id, part: key, position: [0, 0, 0], rotation: NO_TURN }, twist }
}

/** A belt or band always spans its ends, wherever they are. */
function drawLoop({ id, rope }: Cable, ends: [Anchor, Anchor], library: Map<string, Part>): PlacedPart {
  const key = `${PREFIX}${id} ${rope}${JSON.stringify(ends)}`
  if (!library.has(key)) {
    const { name, colors } = library.get(rope!)!
    const loop = loopOf(rope!)!
    const { path, sides } = wrap(loop, ends)
    const ways = path.map((_, i) => unit(add(path[(i + 1) % path.length], path.at(i - 1)!, -1)))
    const across = sides.map((side, i) => {
      const flat = flatten(side, ways[i])
      return length(flat) > 0.01 ? unit(flat) : anySide(ways[i])
    })
    const shape: Shape = { positions: [], normals: [], indices: [], colors: [] }
    addSkin(shape, path, ways, across, { edge: loop.thick / 2, flat: (loop.wide - loop.thick) / 2 }, colors[0].color, true)
    library.set(key, finish(shape, key, name))
  }
  return { id, part: key, position: [0, 0, 0], rotation: NO_TURN }
}

/** The way each cable and rope goes in the finished model, by its id. Those with an end missing are left out, and so are belts and bands. */
export function waysOf(cables: Cable[] = [], model: PlacedPart[], library: Map<string, Part>): Map<number, Vec3[]> {
  const loaded = cables.filter((c) => library.has(partOf(c)))
  const byId = new Map(model.map((p) => [p.id, p]))
  const routes = routesIn(model, loaded, library)
  return new Map(
    loaded.flatMap((c): [number, Vec3[]][] => {
      if (c.rope) {
        const ends = loopOf(c.rope) ? null : anchorsFor(c, byId, library)
        return ends ? [[c.id, hangRope(ends, ropeLength(library.get(c.rope)!))]] : []
      }
      const ports = portsFor(c, byId, library)
      return ports ? [[c.id, routes.get(JSON.stringify(ports))!.route]] : []
    }),
  )
}

function shapeOf(id: string, cable: Part, ends: [Port, Port], cord: ReturnType<typeof lie>, twist: number): Part {
  const shape: Shape = { positions: [], normals: [], indices: [], colors: [] }
  const make = makeOf(cable)
  addCord(shape, make, cord, twist, cable.colors[0].color)
  for (const end of ends) addPlug(shape, cable, make, end)
  return finish(shape, id, cable.name)
}

function finish(shape: Shape, id: string, name: string): Part {
  const low: Vec3 = [Infinity, Infinity, Infinity]
  const high: Vec3 = [-Infinity, -Infinity, -Infinity]
  shape.positions.forEach((v, i) => {
    low[i % 3] = Math.min(low[i % 3], v)
    high[i % 3] = Math.max(high[i % 3], v)
  })
  return { ...shape, id, name, box: [low, high], connectors: [] }
}

// ---- Lengths

/** A real cable is never laid quite as neatly. */
const SLACK = 1.05

export interface Fit {
  /** How long the cable must be, or null if it can't get there without going through a part. */
  needs: number | null
  /** The length to use: the one the user picked, or else the shortest that reaches. Null if there is none. */
  size: number | null
  /** What is wrong with a belt or band. */
  snag?: Snag
}

/** How long each cable must be in the finished model. Cables with an end missing are left out. */
export function fitCables(cables: Cable[] = [], model: PlacedPart[], library: Map<string, Part>): Map<number, Fit> {
  if (!cables.length) return new Map()
  const byId = new Map(model.map((p) => [p.id, p]))
  const routes = routesIn(model, cables, library)
  const unseen = [...routes.values()].filter((r) => r.isBlocked === undefined)
  if (unseen.length) {
    const free = unseen.map(({ route }) => route.filter((p) => distance(p, route[0]) > AT_PLUG && distance(p, route.at(-1)!) > AT_PLUG))
    goThrough(free, model, library).forEach((isBlocked, i) => (unseen[i].isBlocked = isBlocked))
  }
  return new Map(
    cables.flatMap((c): [number, Fit][] => {
      if (c.rope) {
        const ends = library.has(c.rope) ? anchorsFor(c, byId, library) : null
        if (!ends) return []
        const loop = loopOf(c.rope)
        const [needs, size] = loop ? [around(loop, ends), loop.long] : [distance(ends[0].at, ends[1].at), ropeLength(library.get(c.rope)!)]
        return [[c.id, { needs: Math.round(needs), size: Math.round(size), ...(loop && { snag: snagOf(loop, ends) }) }]]
      }
      const ports = portsFor(c, byId, library)
      if (!ports) return []
      const { route, isBlocked } = routes.get(JSON.stringify(ports))!
      // From the tip of one plug to the tip of the other. Sellers don't say whether the plugs count, and this way it reaches either way.
      const span = route.slice(1).reduce((sum, p, i) => sum + distance(p, route[i]), 2 * SMART.exit)
      const needs = isBlocked ? null : Math.ceil(span * SLACK)
      return [[c.id, { needs, size: c.size ?? (needs === null ? null : (LENGTHS.find((size) => size >= needs) ?? null)) }]]
    }),
  )
}

/** What cables and ropes hold together: a spot on the part at each end, and how far apart these can get. */
export interface Tether {
  between: [number, number]
  at: [Vec3, Vec3]
  long: number
}
export function tethersOf(cables: Cable[] = [], model: PlacedPart[], library: Map<string, Part>): Tether[] {
  const byId = new Map(model.map((p) => [p.id, p]))
  const fits = fitCables(cables, model, library)
  return cables.flatMap((c) => {
    if (!fits.has(c.id) || (c.rope && loopOf(c.rope))) return []
    const [a, b] = c.rope ? anchorsFor(c, byId, library)! : portsFor(c, byId, library)!
    return [{ between: [c.ends[0].part, c.ends[1].part], at: [a.at, b.at], long: fits.get(c.id)!.size ?? LENGTHS.at(-1)! }]
  })
}

/** Adds a part to the library for each length, to name in lists. */
export function addLengths(library: Map<string, Part>, pictures: Map<string, string>) {
  const cable = library.get(CABLE)
  if (!cable) return
  for (const [size, id] of SIZES) {
    library.set(id, { ...cable, id, name: `${size} mm ${cable.name}` })
    pictures.set(id, pictures.get(CABLE)!)
  }
}

// ---- Lists and steps

/** Cables as parts to count in a list. One without a length that fits is just a cable. */
export const asParts = (cables: Cable[], fits: Map<number, Fit>): PlacedPart[] =>
  cables.map(({ id, rope }) => ({ id, part: rope ?? SIZES.get(fits.get(id)?.size ?? 0) ?? CABLE, position: [0, 0, 0], rotation: NO_TURN }))

/** Cables with both ends among these parts. */
export const cablesWithin = (cables: Cable[] = [], ids: Set<number>) => cables.filter((c) => c.ends.every((end) => ids.has(end.part)))

/** Cables to plug in during step `at`: the first one with both ends there. */
export function cablesAddedIn(steps: Step[], at: number, cables: Cable[] = []): Cable[] {
  if (!cables.length) return []
  const arriving = addedIn(steps, at)
  return cablesWithin(cables, builtBy(steps, at)).filter(({ ends }) => {
    const fresh = ends.filter((end) => arriving.has(end.part)).length
    return steps[at].joins === undefined ? fresh > 0 : fresh === 1 // a piece brings its own cables along
  })
}
