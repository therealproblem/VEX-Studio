import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { gridError } from '../../src/core/connectors.ts'
import { connectorsLike, convertStep, type PartEntry } from './step.ts'

/** `share` is what this worker converts. `twins` are the parts that others in it copy snap points from. */
export interface Job {
  share: PartEntry[]
  twins: Record<string, PartEntry>
  stepFolder: string
  outFolder: string
}

const { share, twins, stepFolder, outFolder }: Job = workerData
const convert = (entry: PartEntry) => convertStep(entry, readFileSync(join(stepFolder, entry.file)))

parentPort!.postMessage(
  share.map((entry) => {
    const started = performance.now()
    const part = convert(entry)
    if (entry.like) part.connectors = connectorsLike(convert(twins[entry.like]), part)
    const json = JSON.stringify(part)
    writeFileSync(join(outFolder, `${entry.id}.json`), json)
    const count = (kind: string) => part.connectors.filter((c) => c.kind === kind).length || ''
    return {
      name: entry.name,
      'size (mm)': part.box[1].map((v, i) => (v - part.box[0][i]).toFixed(2)).join(' x '),
      holes: count('hole'),
      pins: count('pin'),
      sockets: count('socket'),
      shaft: count('shaft'),
      wheel: count('rim') || count('tire'),
      'off grid (mm)': gridError(part.connectors)?.toFixed(3) ?? '',
      triangles: part.indices.length / 3,
      KB: Math.round(json.length / 1024),
      ms: Math.round(performance.now() - started),
    }
  }),
)
