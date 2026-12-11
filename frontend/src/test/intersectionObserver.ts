import { vi } from 'vitest'

const observers = new Set<FakeIntersectionObserver>()

class FakeIntersectionObserver {
  readonly root = null
  readonly rootMargin: string
  readonly thresholds = [0]
  readonly targets = new Set<Element>()
  private readonly callback: IntersectionObserverCallback

  constructor(callback: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
    this.callback = callback
    this.rootMargin = options.rootMargin ?? '0px'
    observers.add(this)
  }

  observe(target: Element): void {
    this.targets.add(target)
  }

  unobserve(target: Element): void {
    this.targets.delete(target)
  }

  disconnect(): void {
    this.targets.clear()
    observers.delete(this)
  }

  takeRecords(): IntersectionObserverEntry[] {
    return []
  }

  report(target: Element, isIntersecting: boolean, height: number): void {
    const entry = { target, isIntersecting, boundingClientRect: { height } } as IntersectionObserverEntry
    this.callback([entry], this as unknown as IntersectionObserver)
  }
}

export function installIntersectionObserver(): void {
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
}

export function observedElements(): Element[] {
  return [...new Set([...observers].flatMap((observer) => [...observer.targets]))]
}

export function observerMargins(): string[] {
  return [...observers].map((observer) => observer.rootMargin)
}

export function bringNear(target: Element): void {
  for (const observer of [...observers].filter((candidate) => candidate.targets.has(target))) {
    observer.report(target, true, 0)
  }
}

export function sendFar(target: Element, height: number): void {
  for (const observer of [...observers].filter((candidate) => candidate.targets.has(target))) {
    observer.report(target, false, height)
  }
}

export function reportAtMargin(rootMargin: string, target: Element, isIntersecting: boolean): void {
  for (const observer of [...observers].filter((candidate) => candidate.rootMargin === rootMargin && candidate.targets.has(target))) {
    observer.report(target, isIntersecting, 0)
  }
}
