import type { Quat, Vec3 } from './vec.ts'

export interface Pose {
  position: Vec3
  rotation: Quat
}

export interface PlacedPart extends Pose {
  id: number
  /** Which part this is, such as 228-2500-003. */
  part: string
  /** #rrggbb. Left out while the part keeps its CAD colour. */
  color?: string
}

export interface Project {
  version: 1
  kit: 'vexiq'
  parts: PlacedPart[]
}

export const EMPTY: Project = { version: 1, kit: 'vexiq', parts: [] }

export const nextId = (project: Project) => project.parts.reduce((top, p) => Math.max(top, p.id), 0) + 1

/** Swaps in parts with a known id and adds the rest. */
export function putParts(project: Project, parts: PlacedPart[]): Project {
  const incoming = new Map(parts.map((p) => [p.id, p]))
  const kept = project.parts.map((p) => {
    const replacement = incoming.get(p.id)
    incoming.delete(p.id)
    return replacement ?? p
  })
  return { ...project, parts: [...kept, ...incoming.values()] }
}

export const removeParts = (project: Project, ids: Set<number>): Project => ({
  ...project,
  parts: project.parts.filter((p) => !ids.has(p.id)),
})

/** Reads a saved project. Throws a message fit to show the user if anything in it is wrong. */
export function parseProject(text: string): Project {
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('This is not a brick studio project file.')
  }
  if (data?.kit !== 'vexiq' || !Array.isArray(data.parts)) throw new Error('This is not a brick studio project file.')
  if (data.version !== 1) throw new Error('This project was saved by a newer version of the app.')
  const numbers = (value: unknown, count: number) =>
    Array.isArray(value) && value.length === count && value.every((v) => Number.isFinite(v) && Math.abs(v) < 1e6)
  const ids = new Set<number>()
  const parts = data.parts.map((p: any, i: number): PlacedPart => {
    const ok =
      Number.isSafeInteger(p?.id) &&
      p.id > 0 &&
      !ids.has(p.id) &&
      typeof p.part === 'string' &&
      numbers(p.position, 3) &&
      numbers(p.rotation, 4) &&
      Math.abs(Math.hypot(...p.rotation) - 1) < 1e-3 &&
      (p.color === undefined || /^#[0-9a-f]{6}$/i.test(p.color))
    if (!ok) throw new Error(`Part ${i + 1} in this file is damaged, so the project was not opened.`)
    ids.add(p.id)
    return { id: p.id, part: p.part, position: p.position, rotation: p.rotation, ...(p.color && { color: p.color }) }
  })
  return { ...EMPTY, parts }
}

export interface History {
  past: Project[]
  present: Project
  future: Project[]
}

const UNDO_STEPS = 200

export const commit = (h: History, next: Project): History => ({
  past: [...h.past, h.present].slice(-UNDO_STEPS),
  present: next,
  future: [],
})
export const undo = (h: History): History =>
  h.past.length ? { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future] } : h
export const redo = (h: History): History =>
  h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h
