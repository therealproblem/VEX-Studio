import { expect, test } from 'vitest'
import { commit, EMPTY, nextId, parseProject, putParts, redo, removeParts, undo, type History, type PlacedPart } from './project.ts'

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

test.each([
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
