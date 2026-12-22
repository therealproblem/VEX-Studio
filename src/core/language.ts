import { CHINESE } from './chinese.ts'
import { CHINESE_PARTS } from './chinese-parts.ts'

export type Language = 'en' | 'zh-CN'
export type Words = keyof typeof CHINESE

export let language: Language = 'en'
export const setLanguage = (next: Language) => (language = next)

export const isWords = (text: string): text is Words => Object.hasOwn(CHINESE, text)

/** The words in the chosen language, with {0}, {1} and so on replaced by the values. */
export const t = (words: Words, ...values: (string | number)[]) =>
  (language === 'en' ? words : CHINESE[words]).replace(/\{(\d)\}/g, (_, i) => String(values[i]))

export const partName = ({ id, name }: { id: string; name: string }) => (language === 'en' ? name : (CHINESE_PARTS[id] ?? name))

/** What a part is found by: its name in both languages, whichever is chosen. */
export const searchWords = ({ id, name }: { id: string; name: string }) =>
  // Chinese is typed without the space after a size, as in 1x4结构梁.
  `${name} ${CHINESE_PARTS[id] ?? ''}`.replace(/ (?=\p{Script=Han})/gu, '').toLowerCase()
