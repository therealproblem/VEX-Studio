// Usage: node tools/convert/convert.ts [list.json] [folder of STEP files] [output folder]
// Converts every file named "<part name> (<part number>).step". The list adds parts with other file names, and
// details the CAD doesn't show.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import type { PartListing } from '../../src/core/part.ts'
import { GROUP_NAMES, groupOf, sortKey } from './groups.ts'
import type { PartEntry } from './step.ts'
import { saveThumbnails } from './thumbnails.ts'
import type { Job } from './worker.ts'

const [listFile = 'tools/convert/parts.json', stepFolder = 'CAD/VEXIQ', outFolder = 'vex-cad/parts'] = process.argv.slice(2)

const entries = new Map<string, PartEntry>()
for (const file of readdirSync(stepFolder, { recursive: true, encoding: 'utf8' })) {
  const [, name, id] = basename(file).match(/^(.+) \((228-[\d-]+)\)\.step$/i) ?? []
  if (id) entries.set(id, { id, name, file })
}
for (const extra of JSON.parse(readFileSync(listFile, 'utf8')) as (Partial<PartEntry> & { id: string })[]) {
  const entry = { ...entries.get(extra.id), ...extra }
  if (!entry.file || !entry.name) throw new Error(`${extra.id} in ${listFile} has no STEP file`)
  entries.set(extra.id, entry as PartEntry)
}

const listing = [...entries.values()]
  .map(({ id, name }): PartListing => ({ id, name, group: groupOf(name) }))
  .sort((a, b) => GROUP_NAMES.indexOf(a.group) - GROUP_NAMES.indexOf(b.group) || sortKey(a.name).localeCompare(sortKey(b.name)))

mkdirSync(outFolder, { recursive: true })
const twins = Object.fromEntries([...entries.values()].flatMap(({ like }) => (like ? [[like, entries.get(like)!]] : [])))
const count = Math.min(6, Math.ceil(availableParallelism() / 2))
console.log(`Converting ${listing.length} parts…`)
const reports = await Promise.all(
  Array.from({ length: count }, (_, n) => {
    const share = listing.filter((_, i) => i % count === n).map(({ id }) => entries.get(id)!)
    const job: Job = { share, twins, stepFolder, outFolder }
    return new Promise<{ name: string }[]>((resolve, reject) =>
      new Worker(new URL('./worker.ts', import.meta.url), { workerData: job }).on('message', resolve).on('error', reject),
    )
  }),
)
console.log('Drawing thumbnails…')
await saveThumbnails([...entries.keys()], outFolder)
writeFileSync(join(outFolder, 'index.json'), JSON.stringify(listing))
console.table(listing.map((_, i) => reports[i % count][Math.floor(i / count)]))
