import { areSound, dropFromSteps } from './edit-steps.ts'
import { distance, type Quat, type Vec3 } from './vec.ts'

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

/** Where a step is looked at from, and how wide the view was for its height. */
export interface Camera {
  position: Vec3
  target: Vec3
  aspect: number
}

export interface Step {
  /** 0 is the robot. Other numbers are smaller pieces, built on their own and then joined on. */
  piece: number
  /** The new parts, in the order they go on. */
  parts: number[]
  /** Instead of new parts: joins this finished piece on. */
  joins?: number
  name?: string
  /** Left out while the app picks the view. */
  camera?: Camera
}

export interface Project {
  version: 1
  kit: 'vexiq'
  parts: PlacedPart[]
  /** The build steps, once the user has changed them. Until then they are worked out from the parts. */
  steps?: Step[]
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

export function removeParts({ steps, ...project }: Project, ids: Set<number>): Project {
  // Ids are used again, so the steps must not remember a part that is gone.
  const kept = steps && dropFromSteps(steps, ids)
  return { ...project, parts: project.parts.filter((p) => !ids.has(p.id)), ...(kept?.length && { steps: kept }) }
}

/** Groups parts that look the same: same shape, same colour. */
export const alike = (parts: PlacedPart[]): PlacedPart[][] => [...Map.groupBy(parts, (p) => `${p.part} ${p.color ?? ''}`).values()]

/** Reads a saved project. Throws a message fit to show the user if anything in it is wrong. */
export function parseProject(text: string): Project {
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error('This is not a VEX Studio project file.')
  }
  if (data?.kit !== 'vexiq' || !Array.isArray(data.parts)) throw new Error('This is not a VEX Studio project file.')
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
  if (data.steps === undefined) return { ...EMPTY, parts }

  const damaged = new Error('The build steps in this file are damaged, so the project was not opened.')
  if (!Array.isArray(data.steps)) throw damaged
  const steps = data.steps.map((s: any): Step => {
    const { piece, parts, joins, name, camera } = s ?? {}
    const ok =
      Number.isSafeInteger(piece) &&
      piece >= 0 &&
      Array.isArray(parts) &&
      (joins === undefined || Number.isSafeInteger(joins)) &&
      (name === undefined || typeof name === 'string') &&
      (camera === undefined ||
        (numbers(camera?.position, 3) && numbers(camera.target, 3) && numbers([camera.aspect], 1) && camera.aspect > 0 && distance(camera.position, camera.target) > 1))
    if (!ok) throw damaged
    return {
      piece,
      parts,
      ...(joins !== undefined && { joins }),
      ...(name && { name }),
      ...(camera && { camera: { position: camera.position, target: camera.target, aspect: camera.aspect } }),
    }
  })
  if (!areSound(steps, ids)) throw damaged
  return { ...EMPTY, parts, steps }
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
