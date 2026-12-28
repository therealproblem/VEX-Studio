import { anchorAt, tieOf } from './anchors.ts'
import { BALL, createGroups, findBodies, isInside, massOf, type Bodies, type Hinge } from './bodies.ts'
import { BRAIN } from './cables.ts'
import { findMeshes, meet, placeTeeth, TEETH, type Mesh, type Teeth } from './gears.ts'
import type { Part } from './part.ts'
import type { Cable, PlacedPart, Pose } from './project.ts'
import { findJoints, follow, inWorld } from './snap.ts'
import { add, angleBetween, anySide, compose, cross, distance, dot, flatten, inverse, length, mean, NO_TURN, rotate, times, turn, turnBetween, unit, type Vec3 } from './vec.ts'

/** How fast motors turn, in radians per second: half a turn, slow enough to follow the gears by eye. */
const SPEED = Math.PI
/** How firm goals are, next to joints. */
const SOFT = 1e-3
/** What keeps a hinge where it is when nothing moves it, next to joints. Judged by feel. A millimetre on a rail is like a tenth of a radian. */
const GRIP: Record<Hinge['kind'], number> = { shaft: 1e-4, ball: 1e-4, pin: 2e-4, motor: 3e-4, link: 0, slide: 1e-5 }
/** How much firmer that is for what has to go back to where it was. */
const BACK = 1000
/** What it costs to move a gram, next to joints: next to nothing for goals, and more to close a joint, which must not take a long way round. */
const COST = { goal: 1e-14, joint: 1e-5 }
/** Millimetres. Joints are together below the least, crooked ones keep some play, and a step that takes them further apart than the most was too large. */
const APART = { least: 1e-6, play: 0.05, most: 0.5 }
/** How far out joints are held, motors push and brakes hold, in millimetres. */
const OUT = { joint: 10, motor: 100, brake: 1000 }
/** How far a part is pulled at a time, in millimetres. */
const PULL = 40
/** Goals are as near as they get once a step brings them no further than this. */
const DONE = (SOFT * 0.003) ** 2
const TRIES = 30

const XYZ: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]

/** An equation: how far off it is, and by how much that changes when bodies slide along x, y and z and turn around them. */
interface Row {
  off: number
  on: [body: number, by: number[]][]
}
/** What holds bodies together, as equations that always come to nothing. */
interface Joint {
  between: number[]
  rows: () => Row[]
}

const scale = ({ off, on }: Row, by: number): Row => ({ off: off * by, on: on.map(([body, own]) => [body, own.map((v) => v * by)]) })
const isAlong = (a: Vec3, b: Vec3) => Math.abs(dot(a, b)) > 0.999
const squares = (list: number[]) => list.reduce((sum, v) => sum + v * v, 0)
/** The same angle, but at most half a turn. */
const wrap = (angle: number, whole = 2 * Math.PI) => angle - whole * Math.round(angle / whole)

/** A chain, belt or tread, and the wheels it turns. */
interface Loop {
  /** `way` is 1 on those it goes around the way its links go on, and -1 where it passes on their other side. */
  wheels: { id: number; teeth: Teeth; way: number }[]
  /** The ids of its links, in order. Only chain has them. */
  links: number[]
}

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
    for (const [a, b] of joints) {
      const [{ id, end }, link] = a.end.lean ? [a, b] : [b, a]
      const nth = links.indexOf(link.id)
      if (!end.lean || nth < 0 || wheels.has(id)) continue
      const middle = byId.get(id)!.position
      const out = flatten(add(end.at, middle, -1), end.dir)
      const [from, to] = [links[nth], links[(nth + 1) % links.length]].map((id) => byId.get(id)!.position)
      const way = Math.sign(dot(cross(out, add(to, from, -1)), end.dir))
      wheels.set(id, wheel(id, middle, end.dir, length(out), way, Math.round(Math.PI / end.lean), unit(out)))
    }
    return [{ wheels: [...wheels.values()], links }]
  })
  // The others have no teeth, so theirs are about a millimetre each, and a whole number of them goes around.
  const belts = cables.flatMap(({ ends, rope }): Loop[] => {
    if (!rope || tieOf(rope) !== 'belt') return []
    const on = ends.map(({ part, port }) => ({ part, anchor: anchorAt(byId.get(part), port, rope, library) }))
    return [{ links: [], wheels: on.flatMap(({ part, anchor }) => (anchor ? [wheel(part, anchor.at, anchor.axis, anchor.radius!)] : [])) }]
  })
  // A tread belt is a tire around more than one hub.
  const tires = joints.filter(([, { end }]) => end.kind === 'tire' && end.lean === undefined && end.size !== BALL)
  const treads = [...Map.groupBy(tires, ([, { id }]) => id).values()].map((on): Loop => ({ links: [], wheels: on.map(([{ id, end }]) => wheel(id, end.at, end.dir, end.size! / 2)) }))
  return [...chains, ...belts, ...treads].filter(({ wheels }) => wheels.length > 1)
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

export type Motion = ReturnType<typeof startMotion>

/**
 * Lets the parts of a robot move against each other the way the real ones do: around their hinges, and with every gear,
 * chain and belt turning what it is on. What is pulled moves, and the heaviest other body of its piece stays where it is.
 */
export function startMotion(parts: PlacedPart[], cables: Cable[], library: Map<string, Part>) {
  const byId = new Map(parts.map((p) => [p.id, p]))
  const found = findBodies(parts, library, true)
  const { bodies } = found
  const bodyOf = new Map(bodies.flatMap((body, i) => body.map((p): [number, number] => [p.id, i])))
  const loops = findLoops(parts, cables, library, found, bodyOf)
  // The links of a closed chain only follow its sprockets.
  const joined = found.hinges.filter(({ between: [a], kind }) => kind !== 'link' || !found.loops.has(a))

  /** What gears turn on that aren't on anything yet, so that they can be tried on their own. A rack slides there. */
  const GROUND = bodies.length
  /** Whether it is only a shaft that is in nothing else, which holds nothing up. */
  const isBare = (i: number) => bodies[i].every((p) => library.get(p.part)!.connectors[0]?.kind === 'shaft') && joined.filter((h) => h.between.includes(i)).length === 1
  const used = new Set(joined.filter((h) => !h.between.some(isBare)).flatMap((h) => h.between))
  const onLoop = new Map(loops.flatMap(({ wheels }) => wheels.map(({ id, teeth }) => [id, teeth])))
  const alone = bodies.flatMap((body, i): Hinge[] => {
    const geared = body.find((p) => TEETH[p.part] || onLoop.has(p.id))
    if (!geared || used.has(i)) return []
    const { kind, at, axis } = onLoop.get(geared.id) ?? placeTeeth(TEETH[geared.part][0], geared)
    const isOnLine = (p: PlacedPart) =>
      library.get(p.part)!.connectors.map((c) => inWorld(c, p)).some((c) => isAlong(c.dir, axis) && length(flatten(add(c.at, at, -1), axis)) < 0.3)
    if (!body.every((p) => p === geared || isOnLine(p))) return []
    // One that sits in a part, like a bevel gear in a differential, turns there and goes along with it.
    const around = parts.find((p) => used.has(bodyOf.get(p.id)!) && isInside(at, p, library) && !findMeshes([p, geared]).length)
    return [{ between: [around ? bodyOf.get(around.id)! : GROUND, i], at: [at, at], axis, kind: kind === 'rack' ? 'slide' : 'shaft', stops: null, motors: [] }]
  })
  const hinges = [...joined, ...alone]

  const grams = new Map([...new Set(parts.map((p) => p.part))].map((id) => [id, Math.max(0.1, massOf(library.get(id)!))]))
  const masses = [...bodies.map((body) => body.reduce((sum, p) => sum + grams.get(p.part)!, 0)), Infinity]
  const { leadOf, merge } = createGroups(masses.map((_, i) => i))
  for (const { between: [a, b] } of hinges) merge(a, b)
  const pieces = [...Map.groupBy(masses.keys(), leadOf).values()]

  /** Which way each hinge is turned by its motors, if it is. */
  const running = new Map<Hinge, number>()
  /** What stays where it is: the heaviest body of each piece, or the next one while that is pulled. The base of a robot can't be pulled, nor what stays while motors run. */
  function staying(pulled?: number) {
    const isLifted = pulled !== undefined && !running.size && !bodies[pulled].some((p) => p.part === BRAIN)
    const weigh = (i: number) => (isLifted && i === pulled ? 0 : masses[i])
    return new Set(pieces.map((piece) => piece.reduce((most, i) => (weigh(i) > weigh(most) ? i : most))))
  }
  let still = staying()

  const meshes = [
    ...findMeshes(parts).map((mesh) => ({ ...mesh, rest: 0 })),
    ...loops.flatMap(({ wheels: [first, ...others], links }) =>
      others.map((other) => {
        // All that is in a belt turns the same way, whichever way it was put on. Chain can also pass on the other side.
        const isSame = !links.length || first.way * other.way * dot(first.teeth.axis, other.teeth.axis) > 0
        const mesh: Mesh = { teeth: [first.teeth, other.teeth], sides: [1, isSame ? 1 : -1] }
        return { ...mesh, between: [first.id, other.id], rest: meet(mesh).off }
      }),
    ),
  ]
    .map((mesh) => ({ ...mesh, between: mesh.between.map((id) => bodyOf.get(id)!) }))
    .filter(({ between: [a, b] }) => a !== b)

  /** Bodies go by the middle of their joints. Turning around it hardly pulls the joints apart. */
  const middles = masses.map((_, i): Vec3 => {
    const spots = [...hinges.flatMap((h) => (h.between.includes(i) ? [h.at[0]] : [])), ...meshes.flatMap(({ between, teeth }) => teeth.filter((_, end) => between[end] === i).map((t) => t.at))]
    return spots.length ? mean(spots) : (bodies[i]?.[0].position ?? [0, 0, 0])
  })
  const reaches = middles.map((middle, i) => Math.max(20, ...(bodies[i] ?? []).map((p) => distance(p.position, middle))))
  /** Where the bodies are now. A rotation can't tell more than half a turn one way from less the other way, so `spun` adds them up. */
  let poses = middles.map((position) => ({ position, rotation: NO_TURN, spun: [0, 0, 0] as Vec3 }))

  const turned = (body: number, dir: Vec3) => rotate(poses[body].rotation, dir)
  /** Where a point of a body is now, going by where it started. */
  const place = (body: number, start: Vec3) => add(poses[body].position, turned(body, add(start, middles[body], -1)))
  const row = (off: number, ...on: Row['on']): Row => ({ off, on: on.filter(([body]) => !still.has(body)) })
  /** What moves a body in a direction, where this point of it is now, and turns it. */
  const push = (body: number, at: Vec3, dir: Vec3, spin: Vec3 = [0, 0, 0]): Row['on'][0] => [body, [...dir, ...add(cross(add(at, poses[body].position, -1), dir), spin)]]
  const spin = (body: number, axis: Vec3): Row['on'][0] => [body, [0, 0, 0, ...axis]]

  const teethNow = ({ between, teeth }: (typeof meshes)[0]) =>
    teeth.map((t, i) => ({ ...t, at: place(between[i], t.at), axis: turned(between[i], t.axis), side: turned(between[i], t.side) })) as Mesh['teeth']
  const meetNow = (mesh: (typeof meshes)[0]) => meet({ sides: mesh.sides, teeth: teethNow(mesh) })

  /** The equation that a point of one body is as far along a direction as a point of another, which the direction goes with. */
  const level = (a: number, atA: Vec3, dir: Vec3, b: number, atB: Vec3, away = 0) => {
    const [spot, way] = [place(b, atB), turned(a, dir)]
    return row(dot(add(spot, place(a, atA), -1), way) - away, push(b, spot, way), push(a, spot, times(way, -1)))
  }
  /** The equations of a hinge: two points of its line stay on it, and one doesn't go along it. Instead of that, a rail can't roll over. A ball only has the one point. */
  const holdHinge = ({ between: [a, b], at, axis, kind }: Hinge) => {
    const [side, up] = [anySide(axis), cross(axis, anySide(axis))]
    const middle: Vec3 = [0, 0, 0]
    const holds: [out: Vec3, dir: Vec3][] = kind === 'ball' ? [[middle, side], [middle, up], [middle, axis]] : [[axis, side], [axis, up], [times(axis, -1), side], [times(axis, -1), up], kind === 'slide' ? [side, up] : [middle, axis]]
    return holds.map(([out, dir]) => level(a, add(at[0], out, OUT.joint), dir, b, add(at[1], out, OUT.joint)))
  }
  /** The equation of a mesh: as many teeth of both go by. Whole teeth never matter, so nothing has to be counted. */
  const holdMesh = (mesh: (typeof meshes)[0]) => {
    const { along, ends, step, off } = meetNow(mesh)
    const on = ends.map(({ spot, axis, rate }, i) => push(mesh.between[i], spot, times(along, i ? 1 : -1), times(axis, (i ? 1 : -1) * rate * step)))
    return [row(wrap(off - mesh.rest, 1) * step, ...on)]
  }
  /** How far a hinge has turned or slid on from there. */
  const goneFrom = (from: number, { between: [a, b], at, axis, kind }: Hinge): Row => {
    if (kind === 'slide') return level(a, at[0], axis, b, at[1], from)
    const [dir, side] = [turned(a, axis), anySide(axis)]
    return row(wrap(angleBetween(turned(a, side), turned(b, side), dir) - from), spin(b, dir), spin(a, times(dir, -1)))
  }
  /** Keeps a hinge where it is now, as firmly as this. */
  function keep(hinge: Hinge, firm: number): Joint {
    const { between, kind } = hinge
    const { off } = goneFrom(0, hinge)
    return { between, rows: () => (kind === 'ball' ? XYZ.map((k) => row(0, spin(between[1], k), spin(between[0], times(k, -1)))) : [goneFrom(off, hinge)]).map((r) => scale(r, firm)) }
  }
  /** The arms in linkages, each with what it joins and which way it goes from one to the other. */
  const arms = bodies.flatMap((_, arm) => {
    if (still.has(arm)) return []
    const own = hinges.filter(({ between, kind }) => between.includes(arm) && (kind === 'pin' || kind === 'shaft' || kind === 'motor')).map((h) => ({ ...h, on: h.between[h.between[0] === arm ? 1 : 0] }))
    return own.flatMap((a) => own.filter((b) => a.on < b.on && isAlong(a.axis, b.axis)).map((b) => ({ ...a, between: [a.on, b.on] as [number, number], way: flatten(add(b.at[0], a.at[0], -1), a.axis) })))
  })
  /** What two parallel arms of the same length join stays level, also where these are in line and it could cross over. */
  const levels = [...Map.groupBy(arms, ({ between }) => between.join()).values()].flatMap((list) => {
    const isPair = (a: (typeof arms)[0], b: typeof a) => isAlong(a.axis, b.axis) && distance(a.way, b.way) < APART.play && [a.way, flatten(add(b.at[0], a.at[0], -1), a.axis)].every((way) => length(way) > 1)
    return list.filter((a, i) => list.slice(i + 1).some((b) => isPair(a, b))).slice(0, 1).map((h) => keep(h, OUT.joint))
  })
  /** How far along a rack gears can go, from its middle. More racks in a row count as one. */
  const lengthOf = (body: number, { at, axis }: Teeth): [number, number] => {
    const racks = bodies[body].flatMap((p) => (TEETH[p.part] ?? []).map((t) => placeTeeth(t, p))).filter((t) => t.kind === 'rack' && isAlong(t.axis, axis))
    const row = racks.map((t) => ({ away: add(t.at, at, -1), reach: t.reach! })).filter(({ away }) => length(flatten(away, axis)) < 0.3)
    return [Math.min(...row.map((r) => dot(r.away, axis) - r.reach)), Math.max(...row.map((r) => dot(r.away, axis) + r.reach))]
  }
  /** Where rails and racks end. Each has an equation for both, which says how far past it they are. */
  const ends = [
    ...hinges.flatMap(({ between, at, axis, kind, stops }) => (kind === 'slide' && stops ? [{ between, at, axis, stops }] : [])),
    ...meshes.flatMap(({ between: [a, b], teeth: [t, u] }) => {
      if (t.kind === 'rack') return [{ between: [a, b], at: [t.at, u.at], axis: t.axis, stops: lengthOf(a, t) }]
      return u.kind === 'rack' ? [{ between: [b, a], at: [u.at, t.at], axis: u.axis, stops: lengthOf(b, u) }] : []
    }),
  ].map(({ between: [a, b], at, axis, stops }) => ({
    between: [a, b],
    rows: () => [scale(level(a, at[0], axis, b, at[1], stops[0]), -1), level(a, at[0], axis, b, at[1], stops[1])],
  }))

  const [looped, toothed] = [true, false].map((isLoop) => meshes.filter(({ teeth: [t] }) => (t.kind === 'loop') === isLoop).map((mesh) => ({ mesh, between: mesh.between, rows: () => holdMesh(mesh) })))
  const always: Joint[] = [...hinges.map((h) => ({ between: h.between, rows: () => holdHinge(h) })), ...levels, ...looped]

  /** Where the bodies were before they last moved. */
  let last = poses

  /**
   * Brings the goals as near to nothing as they get, by moving everything that is linked to these bodies. With brakes on what has got
   * where it should, it only tidies up: joints get no further apart than they are, and it ends with the first step that doesn't end up
   * about where it should. Near where a linkage is in line, such a step could take it to the other side.
   */
  function settle(starts: number[], goals: () => Row[], brakes?: Joint[]) {
    const joints = [...always, ...(brakes ?? [])]
    const linked = new Set(starts.filter((body) => !still.has(body)))
    for (const body of linked) for (const { between } of joints) if (between.includes(body)) for (const other of between) if (!still.has(other)) linked.add(other)
    if (!linked.size) return
    const isLinked = ({ between }: { between: number[] }) => between.some((body) => linked.has(body))
    const [own, ownEnds] = [joints.filter(isLinked), ends.filter(isLinked)]
    const gripped = hinges.filter((h) => GRIP[h.kind] && isLinked(h)).map((h) => keep(h, GRIP[h.kind]))
    const wanted = () => [...goals(), ...gripped.flatMap((j) => j.rows())].filter(({ on }) => on.every(([body]) => linked.has(body)))
    // The furthest come first, which keeps what is not nothing near the diagonal of the matrix.
    const slots = new Map([...linked].reverse().map((body, i) => [body, i * 6]))
    const size = slots.size * 6
    const weights = [...slots.keys()].flatMap((body) => [1, 1, 1, ...Array<number>(3).fill(reaches[body] ** 2)].map((v) => v * masses[body]))

    /** The cheapest move that brings all rows as near to nothing as they get, by Cholesky factorization. */
    function solve(rows: Row[], cost: number) {
      const m = new Float64Array((size + 1) * size) // with what the rows ask for as its last row
      weights.forEach((weight, i) => (m[i * size + i] = weight * cost))
      for (const { off, on } of rows) {
        for (const [a, byA] of on) {
          const i = slots.get(a)!
          for (let k = 0; k < 6; k++) m[size * size + i + k] -= off * byA[k]
          for (const [b, byB] of on) {
            const j = slots.get(b)!
            if (j <= i) for (let k = 0; k < 6; k++) for (let l = 0; l < 6; l++) m[(i + k) * size + j + l] += byA[k] * byB[l]
          }
        }
      }
      const first: number[] = []
      for (let i = 0; i <= size; i++) {
        let j = 0
        while (j < i && m[i * size + j] === 0) j++
        first.push(j)
        for (; j <= i && j < size; j++) {
          let rest = m[i * size + j]
          for (let k = Math.max(first[i], first[j]); k < j; k++) rest -= m[i * size + k] * m[j * size + k]
          // Rounding could take it below what it can't be less than.
          m[i * size + j] = i === j ? Math.sqrt(Math.max(rest, weights[i] * cost)) : rest / m[j * size + j]
        }
      }
      const move = m.slice(size * size)
      for (let i = size - 1; i >= 0; i--) {
        move[i] /= m[i * size + i]
        for (let k = first[i]; k < i; k++) move[k] -= m[i * size + k] * move[i]
      }
      return [...move]
    }

    /** Moves what is linked. A move has six numbers for each body. */
    function shift(move: number[]) {
      poses = [...poses]
      for (const [body, i] of slots) {
        const [slide, spin] = [move.slice(i, i + 3), move.slice(i + 3, i + 6)] as Vec3[]
        const { position, rotation, spun } = poses[body]
        poses[body] = { position: add(position, slide), rotation: length(spin) ? compose(turn(unit(spin), length(spin)), rotation) : rotation, spun: add(spun, spin) }
      }
    }
    const changeOf = ({ on }: Row, move: number[]) => on.reduce((sum, [body, by]) => by.reduce((s, v, k) => s + v * move[slots.get(body)! + k], sum), 0)
    /** Makes the cheapest move, but nothing goes past its end. */
    function go(rows: Row[], cost: number) {
      let move = solve(rows, cost)
      const past = ownEnds.flatMap((end) => end.rows()).filter((end) => end.off + changeOf(end, move) > 0)
      if (past.length) move = solve([...rows, ...past], cost)
      shift(move)
      return move
    }

    const play = brakes ? Math.max(10 * APART.least, ...own.flatMap((j) => j.rows()).map((r) => Math.abs(r.off))) : APART.play
    /** Puts the joints back together, and what is past its end back to it. Fails if they are too far apart. Crooked ones never quite meet, and keep some play. */
    function join(): boolean {
      for (let last = 2 * APART.most; ; ) {
        const rows = [...own.flatMap((j) => j.rows()), ...ownEnds.flatMap((end) => end.rows()).filter((end) => end.off > 0)]
        const off = Math.max(0, ...rows.map((r) => Math.abs(r.off)))
        if (off < APART.least) return true
        if (!(off < last / 2)) return off <= play
        last = off
        go(rows, COST.joint)
      }
    }

    const missing = () => squares(wanted().map(({ off }) => off))
    const [start, there, missedThere] = [poses, wanted(), missing()]
    if (brakes && missedThere < DONE / BACK) return
    // First all go on the way they went, by as much as brings the goals nearest. It gets linkages past the points where they could go either way.
    if (!brakes) {
      const way = [...slots.keys()].flatMap((body) => [...add(start[body].position, last[body].position, -1), ...add(start[body].spun, last[body].spun, -1)])
      const by = there.map((r) => changeOf(r, way))
      const share = -by.reduce((sum, v, i) => sum + v * there[i].off, 0) / (squares(by) + DONE) // or rounding errors would go on too
      shift(way.map((v) => v * share))
      // What turns around something doesn't go straight on. Its turn is right, so its hinges only slide it into place. Teeth can't tell, as they fit at every step.
      go(hinges.filter(isLinked).flatMap(holdHinge).map(({ off, on }) => ({ off, on: on.map(([body, by]): Row['on'][0] => [body, [...by.slice(0, 3), 0, 0, 0]]) })), COST.joint)
      if (!join() || missing() > missedThere) poses = start
    }
    let damping = COST.goal
    for (let i = 0; i < TRIES; i++) {
      const [before, asked] = [poses, wanted()]
      // Joints stay as they are, so that no play is ever pulled back out of them.
      const move = go([...own.flatMap((j) => j.rows()).map((r) => ({ ...r, off: 0 })), ...asked], damping)
      const isJoined = join()
      const moved = squares(asked.map((r) => changeOf(r, move)))
      const missed = squares(asked.map(({ off }) => off))
      const misses = isJoined ? missing() : missed + 2 * moved
      const bent = moved + misses - missed
      const isGood = brakes ? Math.abs(bent) < moved / 2 : misses < missed
      if (!isGood) poses = before
      if (moved < DONE || (brakes && !isGood)) return
      // The next step would land on the spot if this one had bent just as much.
      damping = Math.max(COST.goal, 2 * damping + bent / move.reduce((sum, v, k) => sum + weights[k] * v * v, 0))
    }
  }

  // Gears are placed a quarter turn at a time, so their teeth may cut into each other. They turn until these fit, as far as they can.
  settle(toothed.flatMap((m) => m.between), () => toothed.flatMap((m) => m.rows()).map((r) => scale(r, SOFT)))
  for (const { mesh } of toothed) mesh.rest = meetNow(mesh).off
  always.push(...toothed)
  last = poses

  /** Chains go on by as many links as their first sprocket has turned by teeth. */
  const chains = loops.flatMap(({ wheels, links }) => {
    const mesh = meshes.find(({ teeth }) => teeth[0] === wheels[0].teeth)
    if (!links.length || !mesh) return []
    /** What goes along with a link: its body, and all that hangs on that. */
    const carried = (body: number) => bodies.flatMap((own, i) => (i === body || (leadOf(i) === leadOf(body) && leadOf(i) !== leadOf(mesh.between[0])) ? own : []))
    return [{ links: links.map((id) => ({ link: byId.get(id)!, along: carried(bodyOf.get(id)!) })), wheels, mesh, way: wheels[0].way, start: lineOf(...mesh.teeth), at: meet(mesh).ends[0].phase, travel: 0 }]
  })
  const onChain = new Set(chains.flatMap(({ links }) => links.flatMap(({ along }) => along.map((p) => p.id))))
  function moveChains() {
    for (const chain of chains) {
      const { phase } = meetNow(chain.mesh).ends[0]
      chain.travel -= chain.way * wrap(phase - chain.at, chain.mesh.teeth[0].count)
      chain.at = phase
    }
  }
  moveChains()

  /** The goal that a spot of a body gets somewhere. */
  const pull = (body: number, start: Vec3, to: Vec3) => XYZ.map((k) => row(SOFT * dot(add(place(body, start), to, -1), k), push(body, place(body, start), times(k, SOFT))))

  let isStalled = false

  return {
    /** Whether a part can move, or with no part, whether any can. */
    canMove(id?: number): boolean {
      if (id === undefined) return hinges.length > 0
      const body = bodyOf.get(id)
      return body !== undefined && !onChain.has(id) && !staying(body).has(body)
    },
    /** One motor of each hinge that has any. */
    motors: hinges.flatMap((h) => h.motors.slice(0, 1)),

    /** A spot on a part, as where it was at the start. */
    spotIn(id: number, at: Vec3): Vec3 {
      const body = bodyOf.get(id)!
      return add(middles[body], rotate(inverse(poses[body].rotation), add(at, poses[body].position, -1)))
    },

    /** Whether a spot can't go any way at all. */
    isStuck(id: number, start: Vec3): boolean {
      const [body, before] = [bodyOf.get(id)!, poses]
      still = staying(body)
      const own = hinges.filter((h) => h.between.includes(body)).map((h) => ({ h, at: goneFrom(0, h).off }))
      // Exactly in line, a linkage could go either way, and so it goes neither. A hair aside it does, or to the other side if it is in line just there.
      for (const aside of [1e-4, -1e-4]) {
        poses = before
        settle([body], () => own.map(({ h, at }) => scale(goneFrom(at + aside, h), SOFT * OUT.motor)))
        const near = poses
        last = near // nothing is under way yet
        const isFree = [...XYZ, ...XYZ.map((k) => times(k, -1))].some((way) => {
          const from = place(body, start)
          settle([body], () => pull(body, start, add(from, way)))
          const gone = distance(place(body, start), from)
          poses = near
          return gone > 0.1
        })
        if (isFree) return false
      }
      last = poses = before
      return true
    },
    /** Whether a motor runs but what it turns can't move. A hand may hold it back. */
    isStalled: () => isStalled,

    /** Runs the hinge that a motor turns, turns it around, and then stops it. Returns whether it has one. */
    switchMotor(id: number): boolean {
      const hinge = hinges.find((h) => h.motors.includes(id))
      if (!hinge) return false
      // Whichever way the shaft is in, it starts counterclockwise for who looks at the socket.
      const motor = parts.find((p) => p.id === hinge.motors[0])!
      const { dir } = inWorld(library.get(motor.part)!.connectors.find((c) => c.kind === 'socket')!, motor)
      const first = dot(dir, hinge.axis) > 0 === (hinge.between[0] === bodyOf.get(motor.id)) ? 1 : -1
      if (running.get(hinge) === -first) running.delete(hinge)
      else running.set(hinge, running.has(hinge) ? -first : first)
      return true
    },

    /** Moves on by this long. A held spot is pulled to where it is wanted. Returns whether there is more to come. */
    advance(seconds: number, hold: { id: number; at: Vec3; to: Vec3 } | null): boolean {
      const before = poses
      const turns = [...running].map(([hinge, way]) => ({ hinge, to: goneFrom(0, hinge).off + way * SPEED * seconds }))
      const held = hold ? bodyOf.get(hold.id)! : undefined
      still = staying(held)
      const spot = hold && place(held!, hold.at)
      const to = hold && add(spot!, add(hold.to, spot!, -1), Math.min(1, PULL / Math.max(1e-9, distance(hold.to, spot!))))
      const goals = () => [...(hold ? pull(held!, hold.at, to!) : []), ...turns.map(({ hinge, to }) => scale(goneFrom(to, hinge), SOFT * OUT.motor))]
      const starts = [...(hold ? [held!] : []), ...turns.flatMap(({ hinge }) => hinge.between)]
      // What moves should do without what else could, in this order: motors that are off, what is on the base, or loose arms would creep along with a shaft, and the rest.
      const rankOf = ({ kind, between }: Hinge) => (kind === 'motor' ? 0 : between.some((i) => still.has(i)) ? 1 : 2)
      const resting = Object.values(Object.groupBy(hinges.filter((h) => GRIP[h.kind] && !running.has(h)), rankOf)).map((list) => ({ list: list!, were: list!.map((h) => keep(h, BACK * GRIP[h.kind])) }))
      settle(starts, goals)
      const now = hold && place(held!, hold.at)
      const brakes = [...running.keys()].map((h) => keep(h, OUT.brake))
      if (hold) brakes.push({ between: [held!], rows: () => pull(held!, hold.at, now!).map((r) => scale(r, 1 / SOFT)) })
      for (const { list, were } of resting) {
        settle(starts, () => were.flatMap((j) => j.rows()), brakes)
        brakes.push(...list.map((h) => keep(h, OUT.brake)))
      }
      isStalled = !hold && seconds > 0 && turns.some(({ hinge, to }) => Math.abs(goneFrom(to, hinge).off) > 0.9 * SPEED * seconds)
      const hasMoved = poses.some(({ position, rotation }, i) => distance(position, before[i].position) > 1e-3 || rotation.some((v, k) => Math.abs(v - before[i].rotation[k]) > 1e-5))
      if (hasMoved || !hold) last = before // a hand that pauses goes on the same way
      moveChains()
      return running.size > 0 || hasMoved
    },

    /** Where all parts are now, in the order they came. */
    parts(): PlacedPart[] {
      const now = new Map(bodies.flatMap((body, i) => body.map((p) => [p.id, follow(p, { position: middles[i], rotation: NO_TURN }, poses[i])])))
      for (const { links, wheels, mesh, start, travel } of chains) {
        const line = lineOf(...teethNow(mesh))
        const [whole, rest] = [Math.floor(travel), travel - Math.floor(travel)]
        const from = (i: number) => links.at((i + whole) % links.length)!.link
        const bars = links.map((_, i) => partWay(from(i).position, from(i + 1).position, rest, wheels))
        links.forEach(({ link, along }, i) => {
          // The other end of each is on the bar of the one before.
          const [was, is] = [add(from(i).position, from(i - 1).position, -1), add(bars[i], bars.at(i - 1)!, -1)].map(unit)
          const pose = { position: bars[i], rotation: compose(turnBetween(was, is), from(i).rotation) }
          for (const p of along) now.set(p.id, follow(follow(p, link, pose), start, line))
        })
      }
      return parts.map((p) => now.get(p.id)!)
    },
  }
}
