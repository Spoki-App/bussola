export function installPopover(): void {
  Object.assign(HTMLElement.prototype, {
    showPopover(this: HTMLElement) {
      this.style.setProperty('display', 'block')
    },
    hidePopover(this: HTMLElement) {
      this.style.removeProperty('display')
    },
  })
}
