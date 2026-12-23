import { expect, test } from 'vitest'
import { commit, EMPTY, nextId, parseProject, putParts, redo, removeParts, undo, type History, type PlacedPart, type Step } from './project.ts'

const part = (id: number, extra: Partial<PlacedPart> = {}): PlacedPart => ({ id, part: 'beam', position: [id, 0, 0], rotation: [0, 0, 0, 1], ...extra })
const project = putParts(EMPTY, [part(1), part(2, { color: '#ff0000' })])

test('adds, replaces and removes parts without touching the original', () => {
  const moved = putParts(project, [part(1, { position: [9, 9, 9] }), part(3)])
  expect(moved.parts.map((p) => p.id)).toEqual([1, 2, 3])
  expect(moved.parts[0].position).toEqual([9, 9, 9])
  expect(project.parts[0].position).toEqual([1, 0, 0])
  expect(removeParts(moved, new Set([1, 3])).parts.map((p) => p.id)).toEqual([2])
  expect(nextId(moved)).toBe(4)
  expect(nextId(EMPTY)).toBe(1)
})

test('undo and redo walk through history, and a new change drops the redo steps', () => {
  let h: History = { past: [], present: EMPTY, future: [] }
  expect(undo(h)).toBe(h)
  h = commit(commit(h, project), putParts(project, [part(3)]))
  expect(undo(h).present).toBe(project)
  expect(undo(undo(h)).present).toBe(EMPTY)
  expect(redo(undo(h))).toEqual(h)
  expect(redo(commit(undo(h), EMPTY)).present).toBe(EMPTY)
})

test('a saved project opens exactly as it was', () => {
  expect(parseProject(JSON.stringify(project))).toEqual(project)
})

test('the name is saved with the project, and one that is no text is dropped', () => {
  const named = { ...project, name: 'Ball lifter' }
  expect(parseProject(JSON.stringify(named))).toEqual(named)
  expect(removeParts(named, new Set([1])).name).toBe('Ball lifter')
  for (const name of [7, null, '  ']) expect(parseProject(JSON.stringify({ ...project, name }))).toEqual(project)
})

test('steps are saved with the project, and forget parts that are deleted', () => {
  const camera = { position: [9, 9, 9], target: [0, 0, 0], aspect: 1.5 } as const
  const steps = [
    { piece: 0, parts: [1], name: 'Base', camera: { ...camera, position: [...camera.position], target: [...camera.target] } },
    { piece: 1, parts: [2], seeThrough: false },
    { piece: 0, parts: [], joins: 1, seeThrough: true },
  ] as Step[]
  const saved = { ...project, steps }
  expect(parseProject(JSON.stringify(saved))).toEqual(saved)
  // Without its only part, piece 1 has no steps and nothing to join on.
  expect(removeParts(saved, new Set([2])).steps).toEqual([steps[0]])
  expect(removeParts(saved, new Set([1, 2]))).toEqual(EMPTY)
  expect(putParts(saved, [part(3)]).steps).toBe(steps)
})

const withSteps = (...steps: unknown[]) => JSON.stringify({ ...project, steps })

test.each([
  ['steps that are not a list', JSON.stringify({ ...project, steps: {} })],
  ['an empty step', withSteps({ piece: 0, parts: [] })],
  ['nothing where a step should be', withSteps(null)],
  ['a part in two steps', withSteps({ piece: 0, parts: [1] }, { piece: 0, parts: [1] })],
  ['a step with an unknown part', withSteps({ piece: 0, parts: [7] })],
  ['a piece joined before it is built', withSteps({ piece: 0, parts: [], joins: 1 }, { piece: 1, parts: [1] })],
  ['pieces joined to each other', withSteps({ piece: 1, parts: [1] }, { piece: 2, parts: [2] }, { piece: 1, parts: [], joins: 2 }, { piece: 2, parts: [], joins: 1 })],
  ['a piece that is never joined', withSteps({ piece: 1, parts: [1] })],
  ['a camera inside what it looks at', withSteps({ piece: 0, parts: [1], camera: { position: [1, 1, 1], target: [1, 1, 1], aspect: 1 } })],
  ['a see-through setting that is neither on nor off', withSteps({ piece: 0, parts: [1], seeThrough: 'yes' })],
  ['text', 'hello'],
  ['another JSON file', '{"parts":[]}'],
  ['null', 'null'],
  ['a newer version', JSON.stringify({ ...project, version: 2 })],
  ['a repeated id', JSON.stringify({ ...project, parts: [part(1), part(1)] })],
  ['a missing position', JSON.stringify({ ...project, parts: [{ ...part(1), position: [1, 2] }] })],
  ['a broken number', JSON.stringify({ ...project, parts: [{ ...part(1), position: [1, null, 2] }] })],
  ['a rotation that would stretch the part', JSON.stringify({ ...project, parts: [part(1, { rotation: [0, 0, 0, 2] })] })],
  ['a colour that is not a colour', JSON.stringify({ ...project, parts: [part(1, { color: 'url(x)' })] })],
])('refuses %s', (_, text) => {
  expect(() => parseProject(text)).toThrow()
})
