import type { Part } from '../core/part.ts'
import type { PlacedPart, Project } from '../core/project.ts'
import type { StepsAnswer, StepsRequest } from './steps.worker.ts'

/** Works out a project's steps in the background. Asking again for the same project gives the same answer at once. */
export type Planner = (project: Project) => Promise<StepsAnswer>

export function createPlanner(library: Map<string, Part>): Planner {
  let worker: Worker | null = null
  /** The parts the worker knows about. */
  let sent: PlacedPart[] | null = null
  let last: { project: Project; answer: Promise<StepsAnswer> } | null = null
  let count = 0

  return (project) => {
    if (last?.project === project) return last.answer
    const request: StepsRequest = { id: ++count, steps: project.steps }
    if (!worker || sent !== project.parts) {
      worker?.terminate() // it may be busy with parts that no longer matter
      worker = new Worker(new URL('./steps.worker.ts', import.meta.url), { type: 'module' })
      sent = project.parts
      // Parts missing from the library can't be drawn or planned.
      const parts = project.parts.filter((p) => library.has(p.part))
      const shapes = [...new Set(parts.map((p) => p.part))].map((id) => ({ ...library.get(id)!, normals: [], colors: [] }))
      request.model = { parts, shapes }
    }
    const asked = worker
    const answer = new Promise<StepsAnswer>((resolve, reject) => {
      asked.addEventListener('message', ({ data }: MessageEvent<StepsAnswer>) => data.id === request.id && resolve(data))
      asked.addEventListener('error', (e) => {
        asked.terminate()
        if (worker === asked) worker = last = null // so asking again has another go
        reject(new Error(e.message))
      })
    })
    asked.postMessage(request)
    last = { project, answer }
    return answer
  }
}
