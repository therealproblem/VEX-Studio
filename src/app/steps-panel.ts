import { guideLines, movedBy } from '../core/explode.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Project } from '../core/project.ts'
import { findJoints, type Joint } from '../core/snap.ts'
import { builtBy } from '../core/steps.ts'
import { add } from '../core/vec.ts'
import type { Style } from './drawing.ts'
import type { StepsAnswer, StepsRequest } from './steps.worker.ts'
import type { View } from './view.ts'

/** The list of build steps and the split-apart slider. Only looks at the project, never changes it. */
export function createStepsPanel(view: View, library: Map<string, Part>, pictures: Map<string, string>) {
  const panel = document.getElementById('steps-panel')!
  const slider = document.getElementById('split') as HTMLInputElement
  const stylePicker = document.getElementById('style') as HTMLSelectElement
  const list = document.getElementById('steps')!
  const notice = document.getElementById('problems')!

  let worker: Worker | null = null
  let project: Project | null = null
  let answer: StepsAnswer | null = null
  let parts = new Map<number, PlacedPart>()
  let joints: Joint[] = []
  /** Which step is on show, or null for the whole robot. */
  let chosen: number | null = null

  /** How far parts have moved for the chosen step and slider. */
  const movedNow = (ids: Iterable<number>) =>
    movedBy(answer!.moves, ids, chosen ?? answer!.plan.steps.length - 1, slider.valueAsNumber / Number(slider.max))

  /** Parts as they stand for the chosen step and slider. */
  function shown(ids: Iterable<number>): PlacedPart[] {
    return [...movedNow(ids)].map(([id, by]) => ({ ...parts.get(id)!, position: add(parts.get(id)!.position, by) }))
  }

  function render() {
    for (const [i, button] of [...list.querySelectorAll('button')].entries())
      button.setAttribute('aria-current', String(i === (chosen === null ? 0 : chosen + 1)))
    if (!answer) return view.show([...parts.values()], new Set(), null)
    const { steps, stuck } = answer.plan
    const step = chosen === null ? null : steps[chosen]
    const fresh = step ? (step.joins ? builtBy(steps, steps.findLastIndex((s) => s.piece === step.joins!.piece)) : step.parts.map((p) => p.id)) : stuck
    const ids = [...(chosen === null ? parts.keys() : builtBy(steps, chosen))]
    view.show(shown(ids), new Set(fresh), null, guideLines(joints, parts, movedNow(ids), library))
  }

  function choose(step: number | null) {
    chosen = step
    render()
    list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }

  const countOf = (n: number) => `${n} ${n === 1 ? 'part' : 'parts'}`

  /** Such as "4 × 1x1 Connector Pin". */
  function describe(ids: number[]): string {
    const names = Map.groupBy(ids, (id) => library.get(parts.get(id)!.part)!.name)
    return [...names].map(([name, same]) => `${same.length} × ${name}`).join(', ')
  }

  function addRow(title: string, detail: string, example: number | undefined, step: number | null) {
    const item = document.createElement('li')
    const button = document.createElement('button')
    const picture = document.createElement('img')
    const text = document.createElement('span')
    const heading = document.createElement('strong')
    picture.alt = ''
    if (example !== undefined) picture.src = pictures.get(parts.get(example)!.part)!
    else picture.hidden = true
    heading.textContent = title
    text.append(heading, detail)
    button.append(picture, text)
    button.addEventListener('click', () => choose(step))
    item.append(button)
    list.append(item)
  }

  function showPlan() {
    const { steps, stuck, loose } = answer!.plan
    list.replaceChildren()
    addRow('Whole robot', countOf(parts.size), undefined, null)
    steps.forEach((step, i) => {
      const ids = step.parts.map((p) => p.id)
      const title = `Step ${i + 1}${step.piece ? `, piece ${step.piece}` : ''}`
      if (step.joins) return addRow(title, `Join piece ${step.joins.piece} on`, undefined, i)
      addRow(title, i === 0 && stuck.length ? `Start: ${describe(ids)}` : describe(ids), ids[0], i)
    })
    notice.textContent = [
      stuck.length && `These parts hold each other in place, so I can't tell how they go together: ${describe(stuck)}. They are outlined. Check whether they overlap.`,
      loose.length && `Not joined to the rest: ${describe(loose)}.`,
    ]
      .filter(Boolean)
      .join(' ')
    slider.disabled = steps.length < 2
  }

  function open(next: Project) {
    panel.hidden = false
    view.setStyle(stylePicker.value as Style)
    if (project === next) return render() // nothing changed, so keep the steps and the place in them
    project = next
    answer = null
    chosen = null
    slider.value = '0'
    slider.disabled = true
    list.replaceChildren()
    // Parts missing from the library can't be drawn or planned.
    parts = new Map(next.parts.filter((p) => library.has(p.part)).map((p) => [p.id, p]))
    joints = findJoints([...parts.values()], library)
    notice.textContent = parts.size ? 'Working out the steps…' : 'Nothing here yet. Build something first.'
    render()
    if (!parts.size) return

    worker?.terminate()
    worker = new Worker(new URL('./steps.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<StepsAnswer>) => {
      stop()
      answer = data
      showPlan()
      if (!panel.hidden) render()
    }
    worker.onerror = (e) => {
      console.error(e.message)
      stop()
      project = null // so opening the steps again has another go
      notice.textContent = "Something went wrong while working out the steps. Go back to Build, then try Steps again."
    }
    const shapes = [...new Set([...parts.values()].map((p) => p.part))].map((id) => ({ ...library.get(id)!, normals: [], colors: [] }))
    const request: StepsRequest = { parts: [...parts.values()], shapes }
    worker.postMessage(request)
  }

  function stop() {
    worker?.terminate()
    worker = null
  }

  stylePicker.addEventListener('change', () => {
    view.setStyle(stylePicker.value as Style)
    render()
  })
  slider.addEventListener('input', () => {
    render()
    if (answer) view.fit(shown(parts.keys()))
  })

  return {
    open,
    close() {
      panel.hidden = true
      view.setStyle('standard')
    },
    isOpen: () => !panel.hidden,
    /** Moves to the next or previous step. Before the first comes the whole robot. */
    go(by: 1 | -1) {
      if (!answer) return
      const row = Math.min(answer.plan.steps.length, Math.max(0, (chosen === null ? 0 : chosen + 1) + by))
      choose(row ? row - 1 : null)
      if (list.contains(document.activeElement)) list.querySelector<HTMLElement>('[aria-current=true]')!.focus()
    },
    fit: () => view.fit(answer ? shown(parts.keys()) : [...parts.values()]),
    /** For the browser test. */
    look: () => ({ answer, shown: answer ? shown(chosen === null ? parts.keys() : builtBy(answer.plan.steps, chosen)) : [] }),
  }
}
