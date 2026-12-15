const DISPLAY_MODE_EVENT = 'test:display-mode'

let displayMode = 'browser'

class WidthQuery extends EventTarget {
  readonly media: string
  private readonly minWidth: number
  private readonly displayMode: string | null
  private matched: boolean

  constructor(media: string) {
    super()
    this.media = media
    this.minWidth = Number(/min-width:\s*(\d+)px/.exec(media)?.[1] ?? 0)
    this.displayMode = /display-mode:\s*([a-z-]+)/.exec(media)?.[1] ?? null
    this.matched = this.matches
    const notify = () => {
      if (this.matches !== this.matched) {
        this.matched = this.matches
        this.dispatchEvent(new Event('change'))
      }
    }
    window.addEventListener('resize', notify)
    window.addEventListener(DISPLAY_MODE_EVENT, notify)
  }

  get matches(): boolean {
    if (this.displayMode !== null) {
      return this.displayMode === displayMode
    }
    return window.innerWidth >= this.minWidth
  }
}

export function setDisplayMode(mode: string): void {
  displayMode = mode
  window.dispatchEvent(new Event(DISPLAY_MODE_EVENT))
}

export function installMatchMedia(): void {
  window.matchMedia = (media: string) => new WidthQuery(media) as unknown as MediaQueryList
}
