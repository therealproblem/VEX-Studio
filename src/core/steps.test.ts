import { expect, test } from 'vitest'
import type { Connector } from './connectors.ts'
import { guidesFor, movedBy, planPulls, planSplit } from './explode.ts'
import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { findJoints, inWorld, join } from './snap.ts'
import { mergeStep, moveStep, splitStep } from './edit-steps.ts'
import { addedIn, builtBy, checkSteps, planSteps, type Plan } from './steps.ts'
import { add, dot, NO_TURN, rotate, times, type Vec3 } from './vec.ts'

/** Lowest and highest corner. */
type Box = [Vec3, Vec3]

/** Parts made of plain boxes, so the test can work out collisions exactly, without the planner's own code. */
const boxes = new Map<string, Box[]>()
const library = new Map<string, Part>()

function define(id: string, solid: Box[], connectors: Connector[]) {
  const positions: number[] = []
  const indices: number[] = []
  for (const [low, high] of solid) {
    const first = positions.length / 3
    for (let i = 0; i < 8; i++) positions.push(i & 1 ? high[0] : low[0], i & 2 ? high[1] : low[1], i & 4 ? high[2] : low[2])
    for (const [a, b, c, d] of [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]])
      indices.push(...[a, b, c, a, c, d].map((i) => first + i))
  }
  const ends = (pick: (...v: number[]) => number, side: 0 | 1) => [0, 1, 2].map((k) => pick(...solid.map((b) => b[side][k]))) as Vec3
  boxes.set(id, solid)
  library.set(id, { id, name: id, box: [ends(Math.min, 0), ends(Math.max, 1)], connectors, colors: [], positions, normals: [], indices })
}

const Z: Vec3 = [0, 0, 1]
const hole = (at: Vec3, dir = Z): Connector => ({ kind: 'hole', at, dir, side: dir[0] ? [0, 1, 0] : [1, 0, 0], through: true })
const pin = (at: Vec3, dir: Vec3): Connector => ({ kind: 'pin', at, dir, side: dir[0] ? [0, 1, 0] : [1, 0, 0], tip: true })

define('beam', [[[-6, -6, -2.25], [31.4, 6, 2.25]]], [hole([0, 0, 0]), hole([12.7, 0, 0]), hole([25.4, 0, 0])])
define('pin', [[[-1.5, -1.5, -6], [1.5, 1.5, 6]], [[-3, -3, -0.8], [3, 3, 0.8]]], [pin([0, 0, -3.175], [0, 0, -1]), pin([0, 0, 3.175], Z)])
// A block with a hole on two sides, so models can turn corners.
define('corner', [[[-6, -6, -2.25], [6, 6, 2.25]], [[-2.25, -6, 4], [2.25, 6, 16]]], [hole([0, 0, 0]), hole([0, 0, 10], [1, 0, 0])])

const put = (id: number, part: string, position: Vec3 = [0, 0, 0]): PlacedPart => ({ id, part, position, rotation: NO_TURN })

const solidOf = (p: PlacedPart): Box[] =>
  boxes.get(p.part)!.map((box) => {
    const [a, b] = box.map((corner) => add(p.position, rotate(p.rotation, corner)))
    return [a.map((v, i) => Math.min(v, b[i])) as Vec3, a.map((v, i) => Math.max(v, b[i])) as Vec3]
  })
const overlap = (a: Box, b: Box, slack: number) => [0, 1, 2].every((k) => a[0][k] < b[1][k] - slack && b[0][k] < a[1][k] - slack)

/** The space a box passes through on its way out. */
function sweep([low, high]: Box, dir: Vec3, travel: number): Box {
  const by = times(dir, travel)
  return [low.map((v, k) => Math.min(v, v + by[k])) as Vec3, high.map((v, k) => Math.max(v, v + by[k])) as Vec3]
}

/** Checks a plan against the two rules, and that each new part has something to attach to. */
function check(parts: PlacedPart[], plan: Plan) {
  const byId = new Map(parts.map((p) => [p.id, p]))
  const joints = findJoints(parts, library)
  const joinedAlong = (a: number, b: number, dir: Vec3) =>
    joints.some(({ male, female }) => {
      if (!((male[0] === a && female[0] === b) || (male[0] === b && female[0] === a))) return false
      return Math.abs(dot(inWorld(library.get(byId.get(male[0])!.part)!.connectors[male[1]], byId.get(male[0])!).dir, dir)) > 0.999
    })
  expect(plan.steps.flatMap((s) => s.parts).sort((a, b) => a - b)).toEqual(parts.map((p) => p.id).sort((a, b) => a - b))

  const built = new Map<number, Set<number>>()
  for (const step of plan.steps) {
    const placed = built.get(step.piece) ?? new Set()
    built.set(step.piece, placed)
    const arriving = step.joins ? [{ ids: [...built.get(step.joins)!], off: plan.piecesOff.get(step.joins) }] : step.parts.map((id) => ({ ids: [id], off: plan.partsOff.get(id) }))
    for (const { ids, off } of arriving) {
      if (!off) continue
      for (const id of ids) {
        for (const other of placed) {
          // Pins slide in their holes. Everything else must have a clear path.
          if (joinedAlong(id, other, off.dir)) continue
          const path = solidOf(byId.get(id)!).map((box) => sweep(box, off.dir, Math.min(off.room, 1e5)))
          const hit = path.some((a) => solidOf(byId.get(other)!).some((b) => overlap(a, b, 0.31)))
          expect(hit, `part ${id} passes through part ${other}`).toBe(false)
        }
      }
      const attached = joints.some((j) => (ids.includes(j.male[0]) && placed.has(j.female[0])) || (ids.includes(j.female[0]) && placed.has(j.male[0])))
      if (!plan.loose.length) expect(attached, `parts ${ids} attach to nothing`).toBe(true)
    }
    for (const { ids } of arriving) for (const id of ids) placed.add(id)
  }
}

const stepIds = (plan: Plan) => plan.steps.map((s) => (s.joins ? `join ${s.joins}` : s.parts.join()))

test('stacks beams and pins from the middle outwards, matching parts together', () => {
  const parts = [put(1, 'beam'), put(2, 'pin', [0, 0, 3.175]), put(3, 'pin', [25.4, 0, 3.175]), put(4, 'pin', [12.7, 0, -3.175]), put(5, 'beam', [0, 0, 6.35])]
  const plan = planSteps(parts, library)
  check(parts, plan)
  expect(stepIds(plan)).toEqual(['1', '2,3,4', '5'])
  expect(plan.partsOff.get(5)).toMatchObject({ dir: [0, 0, 1], room: Infinity })
  expect(plan).toMatchObject({ stuck: [], loose: [] })
})

test('200 random models: every part once, nothing passes through anything, every part attaches', () => {
  let seed = 7
  const random = (below: number) => {
    seed = (seed * 48271) % 2147483647
    return seed % below
  }
  let planned = 0
  let extended = 0
  for (let model = 0; model < 200; model++) {
    const parts = [put(1, 'beam')]
    for (let tries = 0; tries < 60 && parts.length < 14; tries++) {
      const host = parts[random(parts.length)]
      const targets = library.get(host.part)!.connectors
      const target = inWorld(targets[random(targets.length)], host)
      const name = target.kind === 'pin' ? ['beam', 'corner'][random(2)] : 'pin'
      const own = library.get(name)!.connectors
      const pose = join(own[random(own.length)], put(0, name), target, { view: [0, 0, -1], flip: !!random(2), spin: (random(4) * Math.PI) / 2 })
      const added = { ...put(parts.length + 1, name), ...pose }
      const joints = findJoints([...parts, added], library)
      const hits = parts.some((p) => {
        const joined = joints.some((j) => [j.male[0], j.female[0]].includes(p.id) && [j.male[0], j.female[0]].includes(added.id))
        return !joined && solidOf(p).some((a) => solidOf(added).some((b) => overlap(a, b, 0.05)))
      })
      const taken = new Set(joints.flatMap((j) => [j.male.join(), j.female.join()])).size < joints.length * 2
      if (!hits && !taken) parts.push(added)
    }
    const plan = planSteps(parts, library)
    check(parts, plan)
    if (!plan.stuck.length) planned++

    // The slider: nothing has moved at the start, and parts only leave once everything added after them has.
    const last = plan.steps.length - 1
    const moves = planSplit(plan, parts, library)
    const ids = parts.map((p) => p.id)
    for (const by of movedBy(moves, ids, last, 0).values()) expect(by).toEqual([0, 0, 0])
    const early = new Set(plan.steps.slice(0, Math.ceil(plan.steps.length / 2)).flatMap((s) => s.parts))
    if (!plan.steps.some((s) => s.joins)) for (const [id, by] of movedBy(moves, ids, last, 1 / plan.steps.length)) if (early.has(id) && last > 1) expect(by).toEqual([0, 0, 0])
    for (const by of movedBy(moves, ids, last, 1).values()) expect(by.every(Number.isFinite)).toBe(true)

    // Checking steps nobody changed finds nothing wrong with them.
    if (plan.stuck.length) continue
    const same = checkSteps(plan.steps, parts, library)
    check(parts, same)
    expect(same).toMatchObject({ steps: plan.steps, blocked: new Map(), floating: new Map(), loose: plan.loose })

    // Building on after changing the steps: the parts were placed in order of id, so the last few can go on last.
    const before = parts.slice(0, -3)
    const more = checkSteps(planSteps(before, library).steps, parts, library)
    expect(more.steps.flatMap((s) => s.parts).sort((a, b) => a - b)).toEqual(ids)
    if (more.blocked.size + more.floating.size) continue
    check(parts, more)
    extended++
  }
  expect(planned).toBeGreaterThan(190)
  expect(extended).toBeGreaterThan(150)
}, 30_000)

test('locked halves are built as separate pieces, then joined', () => {
  const X: Vec3 = [1, 0, 0]
  const back: Vec3 = [0, 0, -1]
  // 1 and 2 slide out along x together but not alone, and so do 3 and 4.
  define('arm', [[[0, -5, -5], [8, 5, 5]], [[-5, -1.5, -1.5], [0, 1.5, 1.5]], [[-20, -5, 20], [-2, 5, 24]]], [pin([-2.5, 0, 0], [-1, 0, 0]), hole([4, 0, 3])])
  define('key', [[[0, -5, 5.2], [8, 5, 11]], [[2.5, -1.5, 1], [5.5, 1.5, 5.2]]], [pin([4, 0, 3], back)])
  define('frame', [[[-4, -20, -30], [-1, 20, 12]], [[-20, -20, 12], [40, 20, 16]]], [hole([-2.5, 0, 0], X), hole([-10, 0, 14])])
  define('lock', [[[-15, -5, 16.2], [-5, 5, 19]], [[-11.5, -1.5, 13], [-8.5, 1.5, 16.2]]], [pin([-10, 0, 14], back)])
  const parts = [put(1, 'arm'), put(2, 'key'), put(3, 'frame'), put(4, 'lock')]
  const plan = planSteps(parts, library)
  check(parts, plan)
  expect(plan.stuck).toEqual([])
  expect(plan.steps.filter((s) => s.joins)).toHaveLength(1)
  expect(new Set(plan.steps.map((s) => s.piece))).toEqual(new Set([0, 1]))

  // A piece's own steps can't go after it is joined on, and it can't be merged into the robot's steps.
  const joined = plan.steps.length - 1
  expect(checkSteps(plan.steps, parts, library)).toMatchObject({ blocked: new Map(), floating: new Map() })
  expect(moveStep(plan.steps, joined, -1)).toBeNull()
  expect(mergeStep(plan.steps, joined)).toBeNull()

  // The joined piece leaves first and in one go, and is shown on its own while it is being built.
  const last = plan.steps.length - 1
  expect(plan.steps[last].joins).toBeDefined()
  const piece = builtBy(plan.steps, last - 1)
  expect(piece.size).toBe(2)
  const moved = movedBy(planSplit(plan, parts, library), [1, 2, 3, 4], last, 1 / 3)
  const [a, b] = [...piece].map((id) => moved.get(id)!)
  expect(a).toEqual(b)
  expect(Math.abs(a[0])).toBeGreaterThan(10)
  for (const [id, by] of moved) if (!piece.has(id)) expect(by).toEqual([0, 0, 0])

  // Shown one step at a time, only what the step adds has come off, a piece in one go.
  const pulls = planPulls(plan, parts, library)
  expect(pulls).toHaveLength(plan.steps.length)
  pulls.forEach((moves, i) => {
    const added = addedIn(plan.steps, i)
    const pulled = movedBy(moves, builtBy(plan.steps, i), i, 1)
    for (const [id, by] of pulled) if (!added.has(id)) expect(by).toEqual([0, 0, 0])
    if (i < last) return
    expect(pulled.get([...piece][0])).toEqual(pulled.get([...piece][1]))
    expect(Math.abs(pulled.get([...piece][0])![0])).toBeGreaterThan(10)
  })
})

test('a finished piece may be pushed on a short way under something, but not inside a closed box', () => {
  // A beam with a pin at each end, and a tail that hangs down beside the beam they go in. Under a roof it can't leave straight up.
  define('hook', [...boxes.get('beam')!, [[-6, -11, -2.25], [6, -6, 2.25]], [[-6, -11, -20], [6, -8, 2.25]]], [hole([0, 0, 0]), hole([25.4, 0, 0])])
  const roof: Box = [[-10, -16, 30], [35, 16, 34]]
  define('roof', [roof], [])
  define('box', [roof, [[-10, -16, 0], [-8, 16, 34]], [[33, -16, 0], [35, 16, 34]], [[-10, -16, 0], [35, -14, 34]], [[-10, 14, 0], [35, 16, 34]]], [])
  const under = (cover: string) => [put(1, 'beam'), put(2, 'pin', [0, 0, 3.175]), put(3, 'pin', [25.4, 0, 3.175]), put(4, 'hook', [0, 0, 6.35]), put(5, cover)]
  const saved = [{ piece: 0, parts: [1] }, { piece: 0, parts: [5] }, { piece: 1, parts: [4] }, { piece: 1, parts: [2, 3] }, { piece: 0, parts: [], joins: 1 }]
  const plan = checkSteps(saved, under('roof'), library)
  check(under('roof'), plan)
  expect(plan.blocked).toEqual(new Map())
  // It only has to lift its pins out of their holes, which is less far than its tail reaches down. From there it leaves sideways.
  const off = plan.piecesOff.get(1)!
  expect(off).toMatchObject({ dir: [0, 0, 1] })
  expect([off.travel < off.room, off.room < 21]).toEqual([true, true])
  expect(checkSteps(saved, under('box'), library).blocked).toEqual(new Map([[4, [4, 2, 3]]]))
})

test('a finished piece may be held in place for the step that fastens it', () => {
  // An arm of a beam and a pin lies on nothing. Only the rod through it and through the beam below holds it.
  define('rod', [[[-1.5, -1.5, -9], [1.5, 1.5, 9]]], library.get('pin')!.connectors)
  const parts = [put(1, 'beam'), put(4, 'beam', [0, 0, 6.35]), put(5, 'pin', [12.7, 0, 9.525]), put(6, 'rod', [0, 0, 3.175]), put(7, 'pin', [25.4, 0, -3.175])]
  const arm = [{ piece: 0, parts: [1] }, { piece: 1, parts: [4] }, { piece: 1, parts: [5] }, { piece: 0, parts: [], joins: 1 }]
  const [rod, other] = [{ piece: 0, parts: [6] }, { piece: 0, parts: [7] }]
  const after = (...then: typeof arm) => checkSteps([...arm, ...then], parts, library)
  expect(after(rod, other)).toMatchObject({ blocked: new Map(), floating: new Map() })
  // Not while anything else is done first, on the robot or beside it.
  expect(after(other, rod).floating).toEqual(new Map([[3, [4, 5]]]))
  expect(after({ piece: 2, parts: [6] }, { piece: 0, parts: [], joins: 2 }, other).floating).toEqual(new Map([[3, [4, 5]]]))
})

test('parts in the same place are reported as stuck, and the rest still gets steps', () => {
  const parts = [put(1, 'beam'), put(2, 'pin', [0, 0, 3.175]), put(3, 'pin', [25.4, 0, 3.175]), put(4, 'beam', [0, 0, 6.35]), put(5, 'beam', [5, 10, 7]), put(6, 'pin', [12.7, 0, -3.175])]
  const plan = planSteps(parts, library)
  check(parts, plan)
  expect(plan.stuck.sort()).toEqual([4, 5])
  expect(plan.steps.length).toBeGreaterThan(1)
})

test('parts joined to nothing come last and are reported', () => {
  const parts = [put(1, 'beam', [0, 0, 50]), put(2, 'beam'), put(3, 'pin', [0, 0, 3.175])]
  const plan = planSteps(parts, library)
  check(parts, plan)
  expect(plan.loose).toEqual([1])
  expect(stepIds(plan)).toEqual(['2', '3', '1'])
  expect(planSteps([], library)).toMatchObject({ steps: [], stuck: [], loose: [] })
  expect(checkSteps([], [], library)).toMatchObject({ steps: [], stuck: [], loose: [] })
})

test('a closed hole only lets go on its open side', () => {
  define('cup', [[[-6, -6, -4], [6, 6, 2.25]]], [{ ...hole([0, 0, 0]), through: false }])
  const parts = [put(1, 'cup'), put(2, 'pin', [0, 0, 3.175])]
  const plan = planSteps(parts, library)
  expect(plan.steps[1].parts).toEqual([2])
  expect(plan.partsOff.get(2)).toMatchObject({ dir: [0, 0, 1] })
})

test('guide lines join what was pulled apart, straight along the joint', () => {
  const parts = new Map([put(1, 'beam'), put(2, 'pin', [0, 0, 3.175])].map((p) => [p.id, p]))
  const joints = findJoints([...parts.values()], library)
  expect(joints).toHaveLength(1)
  const guides = (by: Vec3) => guidesFor(joints, parts, new Map([[1, [0, 0, 0]], [2, by]]), library)
  expect(guides([0, 0, 0])).toEqual([])
  const [line, plug, ...more] = guides([0, 0, 20])
  expect(more).toEqual([])
  expect(line).toEqual({ ends: [[0, 0, 20], [0, 0, 0]] })
  // The plug fills the hole of the beam, which hasn't moved, and shows on both of its sides.
  expect(plug.plugs).toEqual([2, 1])
  expect(plug.ends.map((end) => end[2]).sort((a, b) => a - b)).toEqual([-3.1, 3.1])
  expect(guides([20, 0, 20])).toEqual([])
})

/** 1 beam, 2 and 3 pins in it, 4 beam on those pins, 5 pin in the outside of 4. */
const stack = [put(1, 'beam'), put(2, 'pin', [0, 0, 3.175]), put(3, 'pin', [25.4, 0, 3.175]), put(4, 'beam', [0, 0, 6.35]), put(5, 'pin', [12.7, 0, 9.525])]
const steps = (...parts: number[][]) => parts.map((ids) => ({ piece: 0, parts: ids }))

test('changed steps: says which parts are blocked or have nothing to hold on to', () => {
  const fine = checkSteps(steps([1], [2, 3], [4], [5]), stack, library)
  expect(fine).toMatchObject({ blocked: new Map(), floating: new Map() })
  check(stack, fine)
  // The pins can't get in once a beam is on either side of them. Until they are, the second beam holds on to nothing.
  const wrong = checkSteps(steps([1], [4], [2, 3], [5]), stack, library)
  expect(wrong).toMatchObject({ blocked: new Map([[2, [3, 2]]]), floating: new Map([[1, [4]]]) })
  // Everything in one step works, because parts go on in the order listed.
  const all = checkSteps(steps([1, 2, 3, 4, 5]), stack, library)
  expect(all).toMatchObject({ blocked: new Map(), floating: new Map() })
  expect([...all.partsOff.keys()].sort()).toEqual([2, 3, 4, 5])
})

test('changed steps: parts placed later go last, and parts that are gone are left out', () => {
  const plan = checkSteps([{ piece: 0, parts: [1], name: 'Base' }, { piece: 0, parts: [2] }], stack, library)
  expect(stepIds(plan)).toEqual(['1', '2', '3', '4', '5'])
  expect(plan.steps[0].name).toBe('Base')
  expect(plan.blocked.size + plan.floating.size).toBe(0)
  expect(stepIds(checkSteps(steps([1], [2, 3], [4], [5]), [...stack.slice(0, 4), { ...stack[4], part: 'unknown' }], library))).toEqual(['1', '2,3', '4'])
})

test('steps can be moved, merged and split', () => {
  const list = [{ piece: 0, parts: [1], name: 'Base' }, { piece: 0, parts: [2, 3] }, { piece: 0, parts: [4], name: 'Top' }]
  expect(moveStep(list, 2, -1)!.map((s) => s.parts)).toEqual([[1], [4], [2, 3]])
  expect(moveStep(list, 0, -1)).toBeNull()
  expect(moveStep(list, 2, 1)).toBeNull()
  expect(mergeStep(list, 1)![0]).toEqual({ piece: 0, parts: [1, 2, 3], name: 'Base' })
  expect(mergeStep(list, 2)![1]).toEqual({ piece: 0, parts: [2, 3, 4], name: 'Top' })
  expect(mergeStep(list, 0)).toBeNull()
  expect(splitStep(list, 1, new Set([3]))!.map((s) => s.parts)).toEqual([[1], [2], [3], [4]])
  expect(splitStep(list, 1, new Set([2, 3]))).toBeNull()
  expect(splitStep(list, 1, new Set())).toBeNull()
  expect(list).toHaveLength(3)
})
