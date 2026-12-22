import { asParts, cablesAddedIn, cablesWithin, layCables } from '../core/cables.ts'
import { mergeStep, moveStep, splitStep } from '../core/edit-steps.ts'
import { guideLines, movedBy } from '../core/explode.ts'
import { language, partName, t } from '../core/language.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Project, Step } from '../core/project.ts'
import { findJoints, type Joint } from '../core/snap.ts'
import { addedIn, builtBy } from '../core/steps.ts'
import { add } from '../core/vec.ts'
import type { Style } from './drawing.ts'
import type { Planner } from './planner.ts'
import type { StepsAnswer } from './steps.worker.ts'
import type { View } from './view.ts'
import { brokenSteps, describe, titleOf } from './words.ts'

/**
 * The list of build steps, the split-apart slider and the step editor. Edits go through `save`, which stores the steps
 * in the project and then calls `open` with the result. Without steps, they are worked out automatically again.
 */
export function createStepsPanel(view: View, library: Map<string, Part>, pictures: Map<string, string>, plan: Planner, save: (steps?: Step[]) => void) {
  const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
  const slider = get<HTMLInputElement>('split')
  const stylePicker = get<HTMLSelectElement>('style')
  const name = get<HTMLInputElement>('step-name')
  const list = get('steps')
  const notice = get('problems')
  const picks = get<HTMLFieldSetElement>('picks')
  const button = (id: string) => get<HTMLButtonElement>(id)

  let isOpen = false
  let project: Project | null = null
  let steps: Step[] = []
  let answer: StepsAnswer | null = null
  let parts = new Map<number, PlacedPart>()
  let joints: Joint[] = []
  /** Which step is on show, or null for the whole robot. */
  let chosen: number | null = null
  /** Parts of the chosen step picked to be split off. */
  let picked = new Set<number>()

  const step = () => (chosen === null ? undefined : steps[chosen])
  const partsOf = (ids: Iterable<number>) => [...ids].map((id) => parts.get(id)!)

  /** How far parts have moved for the chosen step and slider. */
  const movedNow = (ids: Iterable<number>) =>
    movedBy(answer!.moves, ids, chosen ?? steps.length - 1, slider.valueAsNumber / Number(slider.max))

  /** Parts as they stand for the chosen step and slider. */
  function standing(ids: Iterable<number>): PlacedPart[] {
    if (!answer) return partsOf(ids)
    return [...movedNow(ids)].map(([id, by]) => ({ ...parts.get(id)!, position: add(parts.get(id)!.position, by) }))
  }
  /** The same with the cables between them. Split apart, cables would only be in the way. */
  function withCables(ids: Set<number>): PlacedPart[] {
    const placed = standing(ids)
    return slider.valueAsNumber ? placed : [...placed, ...layCables(project?.cables, placed, project!.parts, library)]
  }
  const idsNow = () => (chosen === null ? new Set(parts.keys()) : builtBy(steps, chosen))

  // ---- Drawing the current state

  function render() {
    const now = step()
    const ids = idsNow()
    const fresh = picked.size ? picked : now ? addedIn(steps, chosen!) : new Set(answer?.plan.stuck)
    const outlined = new Set(fresh)
    if (now && !picked.size) for (const c of cablesWithin(project?.cables, ids)) if (c.ends.some((end) => fresh.has(end.part))) outlined.add(c.id)
    view.show(withCables(ids), outlined, null, answer ? guideLines(joints, parts, movedNow(ids), library) : [])

    renderList()
    slider.disabled = !answer || steps.length < 2
    name.disabled = !now
    if (document.activeElement !== name) name.value = now?.name ?? ''
    button('earlier').disabled = !now || !moveStep(steps, chosen!, -1)
    button('later').disabled = !now || !moveStep(steps, chosen!, 1)
    button('merge').disabled = !now || !mergeStep(steps, chosen!)
    button('keep-view').disabled = !now
    button('auto-view').disabled = !now?.camera
    button('auto-steps').disabled = !project?.steps
    renderPicks(now?.parts ?? [])
  }

  function renderList() {
    // Rows are reused, so a click or the keyboard focus isn't lost when something changes meanwhile.
    const count = steps.length ? steps.length + 1 : 0
    while (list.children.length > count) list.lastElementChild!.remove()
    while (list.children.length < count) addRow(list.children.length)
    const { blocked, floating } = answer?.plan ?? {}
    for (const [row, item] of [...list.children].entries()) {
      const at = row - 1
      const now = steps[at]
      const [picture, title, detail, trouble] = ['img', 'strong', 'span span', 'em'].map((part) => item.querySelector<HTMLElement>(part)!)
      item.querySelector('button')!.setAttribute('aria-current', String(at === (chosen ?? -1)))
      title.textContent = now ? titleOf(now, at) : t('Whole robot')
      const count = parts.size === 1 ? t('1 part') : t('{0} parts', parts.size)
      const list = now ? describe([...partsOf(now.parts), ...asParts(cablesAddedIn(steps, at, project?.cables))], library) : count
      detail.textContent = now?.joins === undefined ? list : [t('Join piece {0} on', now.joins), list].filter(Boolean).join(t(', '))
      picture.hidden = !now?.parts.length
      if (now?.parts.length) (picture as HTMLImageElement).src = pictures.get(parts.get(now.parts[0])!.part)!
      /** Names the parts, unless it is all of them. */
      const which = (ids: number[]) => (ids.length === now?.parts.length ? '' : t(': {0}', describe(partsOf(ids), library)))
      trouble.textContent = [
        blocked?.has(at) && t("Can't get in here{0}. Move this step earlier.", which(blocked.get(at)!)),
        floating?.has(at) && t('Nothing to attach to yet{0}. Move this step later.', which(floating.get(at)!)),
      ]
        .filter(Boolean)
        .join(' ')
    }
  }

  function addRow(row: number) {
    const item = document.createElement('li')
    item.innerHTML = '<button><img alt="" /><span><strong></strong><span></span><em></em></span></button>'
    item.querySelector('button')!.addEventListener('click', () => choose(row ? row - 1 : null))
    list.append(item)
  }

  /** Tick boxes to choose which parts of a step to split off. Clicking a part in the 3D view ticks it too. */
  function renderPicks(ids: number[]) {
    picks.hidden = ids.length < 2
    const key = `${language} ${ids}`
    if (picks.dataset.ids !== key) {
      picks.dataset.ids = key
      const boxes = get('pick-list')
      boxes.replaceChildren(
        ...ids.map((id, i) => {
          const label = document.createElement('label')
          const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: String(id) })
          box.addEventListener('change', () => pick(id))
          label.append(box, `${i + 1}. ${partName(library.get(parts.get(id)!.part)!)}`)
          return label
        }),
      )
    }
    for (const box of picks.querySelectorAll('input')) box.checked = picked.has(Number(box.value))
    button('split-off').disabled = !picked.size || picked.size === ids.length
  }

  function renderNotice() {
    if (!answer) return void (notice.textContent = parts.size ? t('Working out the steps…') : t('Nothing here yet. Build something first.'))
    const { stuck, loose } = answer.plan
    notice.textContent = [
      stuck.length && t("These parts hold each other in place, so I can't tell how they go together: {0}. They are outlined. Check whether they overlap.", describe(partsOf(stuck), library)),
      brokenSteps(answer.plan),
      loose.length && t('Not joined to the rest: {0}.', describe(partsOf(loose), library)),
    ]
      .filter(Boolean)
      .join(' ')
  }

  /** Points the camera at the chosen step, just as the manual will show it. */
  function look() {
    const camera = step()?.camera
    if (camera) view.setCamera(camera)
    else if (chosen === null) view.fit(withCables(new Set(parts.keys())))
    else view.fitClearly(withCables(idsNow()))
  }

  // ---- Choosing and changing steps

  function choose(at: number | null) {
    chosen = at
    picked = new Set()
    render()
    look()
    list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }

  function pick(id: number) {
    if (!picked.delete(id)) picked.add(id)
    render()
  }

  function edit(next: Step[] | null, at = chosen) {
    if (!next) return
    chosen = at
    save(next)
    list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }

  /** Swaps in a changed version of the chosen step. */
  const change = (changed: (now: Step) => Step) => step() && edit(steps.with(chosen!, changed(step()!)))

  const move = (by: 1 | -1) => chosen !== null && edit(moveStep(steps, chosen, by), chosen + by)

  function open(next: Project) {
    if (!isOpen) view.setStyle(stylePicker.value as Style)
    isOpen = true
    const seenFrom = step()?.camera
    const isSame = project?.parts === next.parts
    project = next
    picked = new Set()
    if (!isSame) {
      steps = []
      answer = null
      slider.value = '0'
      parts = new Map(next.parts.filter((p) => library.has(p.part)).map((p) => [p.id, p]))
      joints = findJoints([...parts.values()], library)
      renderNotice()
    }
    if (isSame && next.steps) steps = next.steps
    if (chosen !== null && chosen >= steps.length) chosen = null
    render()
    if (!isSame) look()
    else if (step()?.camera !== seenFrom) look()
    if (!parts.size) return

    plan(next).then(
      (data) => {
        if (project !== next || !isOpen) return
        answer = data
        steps = data.plan.steps
        if (chosen !== null && chosen >= steps.length) chosen = null
        renderNotice()
        render()
      },
      (error) => {
        console.error(error)
        if (project !== next) return
        project = null
        notice.textContent = t('Something went wrong while working out the steps. Go back to Build, then try Steps again.')
      },
    )
  }

  name.addEventListener('change', () => {
    const text = name.value.trim()
    if (text !== (step()?.name ?? '')) change(({ name: _, ...now }) => ({ ...now, ...(text && { name: text }) }))
  })
  name.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' && e.key !== 'Enter') return
    e.stopPropagation() // Escape would leave the steps
    if (e.key === 'Escape') name.value = step()?.name ?? ''
    name.blur()
  })
  const onClick: Record<string, () => void> = {
    earlier: () => move(-1),
    later: () => move(1),
    merge: () => chosen !== null && edit(mergeStep(steps, chosen), chosen - 1),
    'split-off': () => chosen !== null && edit(splitStep(steps, chosen, picked)),
    'keep-view': () => change((now) => ({ ...now, camera: view.getCamera() })),
    'auto-view': () => change(({ camera: _, ...now }) => now),
    'auto-steps': () => save(undefined),
  }
  for (const [id, action] of Object.entries(onClick)) button(id).addEventListener('click', action)

  stylePicker.addEventListener('change', () => {
    view.setStyle(stylePicker.value as Style)
    render()
  })
  slider.addEventListener('input', () => {
    render()
    if (answer) view.fit(standing(parts.keys()))
  })

  return {
    open,
    close() {
      isOpen = false
      view.setStyle('standard')
    },
    move,
    /** Moves to the next or previous step. Before the first comes the whole robot. */
    go(by: 1 | -1) {
      if (!steps.length) return
      const row = Math.min(steps.length, Math.max(0, (chosen ?? -1) + 1 + by))
      choose(row ? row - 1 : null)
      if (list.contains(document.activeElement)) list.querySelector<HTMLElement>('[aria-current=true]')!.focus()
    },
    fit: () => view.fit(withCables(idsNow())),
    /** Shows everything again in the chosen language. */
    translate() {
      render()
      if (project) renderNotice()
    },
    /** A click on a part in the 3D view picks it, if it is one of several new ones in the chosen step. */
    click(id: number | undefined) {
      const ids = step()?.parts ?? []
      if (id !== undefined && ids.length > 1 && ids.includes(id)) pick(id)
    },
    /** For the browser test. */
    look: () => ({ answer, shown: answer ? standing(idsNow()) : [] }),
  }
}
