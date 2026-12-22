import { asParts, cablesAddedIn, cablesWithin, fitCables, layCables } from '../core/cables.ts'
import { isWords, language, partName, t } from '../core/language.ts'
import type { Part } from '../core/part.ts'
import { alike, type PlacedPart, type Project } from '../core/project.ts'
import { addedIn, builtBy } from '../core/steps.ts'
import type { Planner } from './planner.ts'
import type { View } from './view.ts'
import { brokenSteps, cableTrouble, titleOf } from './words.ts'

/** Sharp enough for print: about 200 dots per inch on A4. */
const PICTURE = { width: 1600, height: 1300 }

/** The manual: a page for each step and a list of all parts, printed or saved as PDF by the browser. */
export function createManual(view: View, library: Map<string, Part>, pictures: Map<string, string>, plan: Planner, colorNames: Map<string, string>) {
  const pages = document.getElementById('pages')!
  const note = document.getElementById('manual-note')!
  const print = document.getElementById('print') as HTMLButtonElement
  /** What the pages show, or are being drawn for. */
  let project: Project | null = null
  let isDone = false
  /** Goes up whenever the pages being drawn are no longer wanted. */
  let run = 0

  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...content: (Node | string)[]) => {
    const made = document.createElement(tag)
    made.className = className
    made.append(...content)
    return made
  }

  /** One line per kind of part, with a picture and how many. */
  function partsList(parts: PlacedPart[], hasNumbers: boolean) {
    const rows = alike(parts).map((same) => {
      const [{ part, color }] = same
      const picture = Object.assign(new Image(), { src: pictures.get(part)!, alt: '' })
      const colorName = color && (colorNames.get(color) ?? color)
      const details = [colorName && isWords(colorName) ? t(colorName) : colorName, hasNumbers && part].filter(Boolean).join(t(', '))
      return element('li', '', picture, element('b', '', `${same.length} ×`), element('span', '', partName(library.get(part)!), element('small', '', details)))
    })
    return element('ul', rows.length > 9 ? 'needed small' : 'needed', ...rows)
  }

  async function addPage(page: HTMLElement) {
    pages.append(page)
    // A picture that isn't ready yet would print as a blank.
    await Promise.all([...page.querySelectorAll('img')].map((img) => img.decode().catch(() => console.error(`No picture: ${img.src}`))))
  }

  function clear() {
    for (const img of pages.querySelectorAll<HTMLImageElement>('.shot img')) URL.revokeObjectURL(img.src)
    pages.replaceChildren()
  }

  async function draw(next: Project) {
    const mine = ++run
    const isWanted = () => mine === run
    const parts = new Map(next.parts.filter((p) => library.has(p.part)).map((p) => [p.id, p]))
    if (!parts.size) return void (note.textContent = t('Nothing here yet. Build something first.'))
    note.textContent = t('Drawing the pages…')
    const answer = await plan(next)
    const { steps } = answer.plan
    const fits = fitCables(next.cables, next.parts, library)
    const numberOf = (page: number) => element('span', '', t('{0} of {1}', page, steps.length + 1))
    for (const [i, step] of steps.entries()) {
      if (!isWanted()) return
      const fresh = addedIn(steps, i)
      const standing = [...builtBy(steps, i)].map((id) => parts.get(id)!)
      const cables = cablesWithin(next.cables, new Set(standing.map((p) => p.id)))
      const plugIn = cablesAddedIn(steps, i, next.cables)
      for (const c of cables) if (c.ends.some((end) => fresh.has(end.part))) fresh.add(c.id)
      const url = URL.createObjectURL(await view.picture([...standing, ...layCables(next.cables, standing, next.parts, library)], fresh, step.camera, PICTURE.width, PICTURE.height))
      if (!isWanted()) return URL.revokeObjectURL(url)
      const picture = Object.assign(new Image(), { src: url, alt: t('The robot after step {0}, with the new parts outlined', i + 1) })
      const needed = [
        ...(step.joins === undefined ? [] : [element('p', 'needed', t('Join piece {0} on.', step.joins))]),
        ...(step.joins === undefined || plugIn.length ? [partsList([...step.parts.map((id) => parts.get(id)!), ...asParts(plugIn, fits)], false)] : []),
      ]
      const foot = element('p', 'foot', numberOf(i + 1))
      await addPage(element('section', 'page', element('h2', '', titleOf(step, i)), ...needed, element('div', 'shot', picture), foot))
    }
    if (!isWanted()) return
    const all = [...parts.values(), ...asParts(cablesWithin(next.cables, new Set(parts.keys())), fits)].sort((a, b) => partName(library.get(a.part)!).localeCompare(partName(library.get(b.part)!), language, { numeric: true }))
    const title = element('h2', '', t('All parts ({0})', all.length))
    await addPage(element('section', 'page all', title, partsList(all, true), element('p', 'foot', element('span', '', t('Unofficial. Not made or approved by VEX Robotics.')), numberOf(steps.length + 1))))
    if (!isWanted()) return
    isDone = true
    print.disabled = false
    const missing = next.parts.length - parts.size
    const { stuck } = answer.plan
    note.textContent = [
      t('{0} pages.', steps.length + 1),
      brokenSteps(answer.plan) || (stuck.length && t("Some parts overlap, so step 1 can't be right.")),
      ...(next.cables ?? []).map((c) => cableTrouble(c, next, fits, library)),
      missing && t('{0} parts are missing from your library, so they are left out.', missing),
    ]
      .filter(Boolean)
      .join(' ')
  }

  /** Draws the pages again the next time the manual is opened. */
  function forget() {
    project = null
    run++
  }

  return {
    forget,
    open(next: Project) {
      if (project === next && isDone) return // nothing changed since it was drawn
      project = next
      isDone = false
      print.disabled = true
      clear()
      draw(next).catch((error) => {
        console.error(error)
        if (project !== next) return
        project = null
        note.textContent = t('Something went wrong while making the manual. Go back to Steps, then try Manual again.')
      })
    },
    close() {
      if (!isDone) forget() // stop drawing: the view is needed elsewhere
    },
  }
}
