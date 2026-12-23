import type { Part } from './part.ts'
import type { Cable, PlacedPart, PortRef, Pose, Step } from './project.ts'
import { createRouter, goThrough, TIGHTEST, tightest, type Router } from './route.ts'
import { addedIn, builtBy } from './steps.ts'
import { add, cross, dot, distance, flatten, length, NO_TURN, rotate, times, turn, unit, type Vec3 } from './vec.ts'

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
  const used = cables.flatMap((c) => c.ends)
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

// ---- Shape. In VEX's model the first plug points along -x, with its latch towards +z.

/** The point of the plug that goes to a port's `at`. */
const PLUG_FRONT: Vec3 = [-6.45, 2.2, -3.05]
/** Where the cord comes out, measured from there. */
const CORD = { start: 6.45, exit: 13.2, up: 3.05 }
/** The cord is a flat ribbon with round edges. */
const EDGE_RADIUS = 1.2
const HALF_FLAT = 2.2
const SECTION = Array.from({ length: 14 }, (_, i): [number, number, number] => {
  const isRight = i < 7
  const angle = ((i % 7) / 6 - 0.5 + (isRight ? 0 : 1)) * Math.PI
  return [Math.cos(angle), Math.sin(angle), isRight ? HALF_FLAT : -HALF_FLAT]
})
const BENDS = 48

type Shape = Pick<Part, 'positions' | 'normals' | 'indices' | 'colors'>

/** The triangles of the first plug. The cord comes first in VEX's model. */
function plugOf(cable: Part): Part['colors'] {
  const isPlug = (i: number) => cable.positions[cable.indices[i] * 3] < 20
  return cable.colors.slice(1).filter(({ start }) => isPlug(start))
}

function addPlug(shape: Shape, cable: Part, { at, out, up }: Port) {
  const side = cross(up, out)
  const place = ([x, y, z]: Vec3) => add(add(times(out, x), side, y), up, z)
  const moved = new Map<number, number>()
  const vertex = (i: number) => {
    const known = moved.get(i)
    if (known !== undefined) return known
    const next = shape.positions.length / 3
    const read = (list: number[]) => list.slice(i * 3, i * 3 + 3) as Vec3
    shape.positions.push(...add(at, place(add(read(cable.positions), PLUG_FRONT, -1))))
    shape.normals.push(...place(read(cable.normals)))
    moved.set(i, next)
    return next
  }
  for (const { start, count, color } of plugOf(cable)) {
    shape.colors.push({ start: shape.indices.length, count, color })
    for (let i = start; i < start + count; i++) shape.indices.push(vertex(cable.indices[i]))
  }
}

/** The point this far out from the back of a port, in the middle of the cord. */
const along = ({ at, out, up }: Port, distance: number) => add(add(at, up, CORD.up), out, distance)

/** A smooth way from where the cord leaves one plug to the other, if nothing is in between. */
function curveOf(ends: [Port, Port]): Vec3[] {
  const [a, b] = ends.map((end) => along(end, CORD.exit))
  const reach = 15 + 0.35 * length(add(a, b, -1))
  const [bendA, bendB] = [add(a, ends[0].out, reach), add(b, ends[1].out, reach)]
  return Array.from({ length: BENDS + 1 }, (_, i) => {
    const [t, s] = [i / BENDS, 1 - i / BENDS]
    return add(add(add(times(a, s ** 3), bendA, 3 * s * s * t), bendB, 3 * s * t * t), b, t ** 3)
  })
}

/** This close to a plug, the cord always touches the part that the port is in. */
const AT_PLUG = 9

/** A smooth way that goes around whatever is in between. */
function routeOf(ends: [Port, Port], router: Router): Vec3[] {
  const [a, b] = ends.map((end) => along(end, CORD.exit))
  const curve = curveOf(ends)
  const isClear = router.isClear(curve.filter((p) => distance(p, a) > AT_PLUG && distance(p, b) > AT_PLUG))
  const route = isClear && tightest(curve) > TIGHTEST ? curve : router.find(a, ends[0].out, b, ends[1].out)
  router.lay(route)
  return route
}

function addCord(shape: Shape, ends: [Port, Port], route: Vec3[], color: Vec3) {
  const path = [along(ends[0], CORD.start), ...route, along(ends[1], CORD.start)]
  const last = path.length - 1
  const ways: Vec3[] = []
  const sides: Vec3[] = []
  path.forEach((_, i) => {
    const step = add(path[Math.min(i + 1, last)], path[Math.max(i - 1, 0)], -1)
    ways.push(length(step) > 1e-6 ? unit(step) : ways[i - 1])
    sides.push(unit(flatten(sides[i - 1] ?? cross(ends[0].up, ends[0].out), ways[i])))
  })
  // Spread what twist is left over the whole cord. Either way round fits, so it is never more than a quarter turn.
  const goal = cross(ends[1].up, ends[1].out)
  const left = Math.atan2(dot(cross(sides[last], goal), ways[last]), dot(sides[last], goal))
  const twist = left - Math.PI * Math.round(left / Math.PI)

  const first = shape.positions.length / 3
  const start = shape.indices.length
  path.forEach((at, i) => {
    const side = rotate(turn(ways[i], twist * (i / last)), sides[i])
    const up = cross(ways[i], side)
    for (const [x, y, flat] of SECTION) {
      const normal = add(times(side, x), up, y)
      shape.positions.push(...add(add(at, side, flat), normal, EDGE_RADIUS))
      shape.normals.push(...normal)
    }
  })
  const size = SECTION.length
  for (let i = 0; i < last; i++)
    for (let k = 0; k < size; k++) {
      const [a, b] = [first + i * size + k, first + i * size + ((k + 1) % size)]
      shape.indices.push(a, b, b + size, a, b + size, a + size)
    }
  shape.colors.push({ start, count: shape.indices.length - start, color })
}

/** A cable is drawn like a part, but with a shape of its own that lasts until something it is plugged into moves. */
const PREFIX = 'cable '
export const isCableShape = (part: string) => part.startsWith(PREFIX)

/** Where both ends of a cable go, or null if one is missing. */
function portsFor({ ends }: Cable, parts: Map<number, PlacedPart>, library: Map<string, Part>): [Port, Port] | null {
  const ports = ends.flatMap((end) => {
    const placed = parts.get(end.part)
    return placed && library.has(placed.part) ? [inWorld(portsOf(placed.part)[end.port], placed)] : []
  })
  return ports.length === 2 ? (ports as [Port, Port]) : null
}

interface Route {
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
    const ports = portsFor(c, byId, library)
    return ports ? [{ key: JSON.stringify(ports), ports }] : []
  })
  const known = laid.get(model) ?? { router: createRouter(model, library), routes: [] }
  laid.set(model, known)
  const changed = known.routes.findIndex(({ key }, i) => key !== wanted[i]?.key)
  if (changed >= 0) {
    known.routes.length = changed
    known.router.clear()
    for (const { route } of known.routes) known.router.lay(route)
  }
  for (const { key, ports } of wanted.slice(known.routes.length)) known.routes.push({ key, route: routeOf(ports, known.router) })
  return new Map(known.routes.map((r) => [r.key, r]))
}

/**
 * Cables ready to draw between these parts. Their shapes go in the library. Cables with an end missing are left out.
 * They go around the parts of the finished model, so that a cable looks the same in every step. A cable with an end
 * that isn't where it is in the model, because it is being carried, hangs loose until it is put down.
 */
export function layCables(cables: Cable[] = [], parts: PlacedPart[], model: PlacedPart[], library: Map<string, Part>): PlacedPart[] {
  if (!library.has(CABLE) || !cables.length) return []
  const byId = new Map(parts.map((p) => [p.id, p]))
  const routes = routesIn(model, cables, library)
  return cables.flatMap((c) => {
    const ports = portsFor(c, byId, library)
    if (!ports) return []
    return [draw(c, ports, routes.get(JSON.stringify(ports))?.route ?? curveOf(ports), library)]
  })
}

/** A cable that goes this way between these parts, ready to draw. */
export function layAlong(cable: Cable, route: Vec3[], parts: PlacedPart[], library: Map<string, Part>): PlacedPart {
  return draw(cable, portsFor(cable, new Map(parts.map((p) => [p.id, p])), library)!, route, library)
}

function draw({ id }: Cable, ports: [Port, Port], route: Vec3[], library: Map<string, Part>): PlacedPart {
  const key = `${PREFIX}${id} ${JSON.stringify([ports, route.map((p) => p.map(Math.round))])}`
  if (!library.has(key)) library.set(key, shapeOf(key, library.get(CABLE)!, ports, route))
  return { id, part: key, position: [0, 0, 0], rotation: NO_TURN }
}

/** The way each cable goes in the finished model, by its id. Cables with an end missing are left out. */
export function waysOf(cables: Cable[] = [], model: PlacedPart[], library: Map<string, Part>): Map<number, Vec3[]> {
  if (!library.has(CABLE) || !cables.length) return new Map()
  const byId = new Map(model.map((p) => [p.id, p]))
  const routes = routesIn(model, cables, library)
  return new Map(
    cables.flatMap((c) => {
      const ports = portsFor(c, byId, library)
      return ports ? [[c.id, routes.get(JSON.stringify(ports))!.route]] : []
    }),
  )
}

function shapeOf(id: string, cable: Part, ends: [Port, Port], route: Vec3[]): Part {
  const shape: Shape = { positions: [], normals: [], indices: [], colors: [] }
  addCord(shape, ends, route, cable.colors[0].color)
  for (const end of ends) addPlug(shape, cable, end)
  const low: Vec3 = [Infinity, Infinity, Infinity]
  const high: Vec3 = [-Infinity, -Infinity, -Infinity]
  shape.positions.forEach((v, i) => {
    low[i % 3] = Math.min(low[i % 3], v)
    high[i % 3] = Math.max(high[i % 3], v)
  })
  return { ...shape, id, name: cable.name, box: [low, high], connectors: [] }
}

// ---- Lengths

/** A real cable is never laid quite as neatly. */
const SLACK = 1.05

export interface Fit {
  /** How long the cable must be, or null if it can't get there without going through a part. */
  needs: number | null
  /** The length to use: the one the user picked, or else the shortest that reaches. Null if there is none. */
  size: number | null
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
    cables.flatMap((c) => {
      const ports = portsFor(c, byId, library)
      if (!ports) return []
      const { route, isBlocked } = routes.get(JSON.stringify(ports))!
      // From the tip of one plug to the tip of the other. Sellers don't say whether the plugs count, and this way it reaches either way.
      const span = route.slice(1).reduce((sum, p, i) => sum + distance(p, route[i]), 2 * CORD.exit)
      const needs = isBlocked ? null : Math.ceil(span * SLACK)
      return [[c.id, { needs, size: c.size ?? (needs === null ? null : (LENGTHS.find((size) => size >= needs) ?? null)) }]]
    }),
  )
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
  cables.map(({ id }) => ({ id, part: SIZES.get(fits.get(id)?.size ?? 0) ?? CABLE, position: [0, 0, 0], rotation: NO_TURN }))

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
