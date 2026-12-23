/** A box for a name. Enter or leaving it saves what was typed, Escape drops it. `now` gives the name as it is saved. */
export function nameBox(box: HTMLInputElement, now: () => string, save: (name: string) => void) {
  box.addEventListener('change', () => {
    const name = box.value.trim()
    if (name !== now()) save(name)
  })
  box.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' && e.key !== 'Enter') return
    e.stopPropagation() // Escape would go back to building
    if (e.key === 'Escape') box.value = now()
    box.blur()
  })
  /** Shows the saved name, unless one is being typed. */
  return () => {
    if (document.activeElement !== box) box.value = now()
  }
}
