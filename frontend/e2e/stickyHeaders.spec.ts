import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Locator, type Page } from '@playwright/test'

import { E2E_TOKEN } from './constants.ts'

const FILES = 40
const THREADS = 6

let root = ''
let repositories = 0

function git(repo: string, ...args: string[]) {
  execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
}

function createRepository(): string {
  repositories += 1
  const repo = join(root, `many-${String(repositories)}`)
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'e2e@example.com')
  git(repo, 'config', 'user.name', 'E2E Reviewer')
  git(repo, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(repo, 'README.md'), 'many\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'checkout', '-q', '-b', 'many')
  for (let index = 0; index < FILES; index++) {
    writeFileSync(join(repo, `module_${String(index).padStart(2, '0')}.py`), `def value_${String(index)}():\n    return ${String(index)}\n`)
  }
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'many')
  return repo
}

async function openReview(page: Page) {
  await page.goto(`/?token=${E2E_TOKEN}`)
  const repo = await page.request.post('/api/repos', { data: { path: createRepository() } })
  const { id: repoId } = (await repo.json()) as { id: number }
  const review = await page.request.post(`/api/repos/${String(repoId)}/reviews`, { data: { head_ref: 'many', base_ref: 'main' } })
  const { id: reviewId } = (await review.json()) as { id: number }
  for (let index = 0; index < THREADS; index++) {
    await page.request.post(`/api/reviews/${String(reviewId)}/threads`, { data: { scope: 'review', body: `Remark ${String(index)}: keep the names short and the modules small.` } })
  }
  await page.goto(`/reviews/${String(reviewId)}`)
  await expect(page.locator('article.unit-card').first()).toBeVisible()
}

async function box(locator: Locator) {
  const found = await locator.boundingBox()
  if (!found) {
    throw new Error('not rendered')
  }
  return found
}

async function scrollToEnd(scroller: Locator): Promise<number> {
  return scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight
    return element.scrollTop
  })
}

async function topmostIsInside(header: Locator, x: number, y: number): Promise<boolean> {
  return header.evaluate((element, [left, top]) => element.contains(document.elementFromPoint(left, top)), [x, y] as const)
}

async function coversTheTop(scroller: Locator, header: Locator): Promise<boolean> {
  const outer = await box(scroller)
  const inner = await box(header)
  const points = [
    [outer.x + 2, inner.y + 1],
    [outer.x + outer.width / 2, inner.y + 1],
    [outer.x + outer.width - 20, inner.y + inner.height - 1],
  ]
  for (const [x, y] of points) {
    if (!(await topmostIsInside(header, x, y))) {
      return false
    }
  }
  return true
}

async function background(locator: Locator): Promise<string> {
  return locator.evaluate((element) => getComputedStyle(element).backgroundColor)
}

test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'bussola-e2e-sticky-'))
})

test.afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

test.use({ viewport: { width: 1500, height: 560 } })

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the files toggle stays at the top of the files bar while it scrolls, open or hidden (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await page.addInitScript(() => { window.localStorage.setItem('bussola.filesHidden', 'false') })
    await openReview(page)
    const sidebar = page.getByRole('complementary', { name: 'Files' })
    const header = sidebar.locator('.sidebar-header')
    const toggle = sidebar.getByRole('button', { name: 'Files' })
    const before = await box(toggle)
    const offset = before.y - (await box(sidebar)).y

    expect(await scrollToEnd(sidebar)).toBeGreaterThan(100)

    expect(await box(toggle)).toEqual(before)
    await expect(toggle).toBeInViewport({ ratio: 1 })
    expect((await box(header)).y).toBeCloseTo((await box(sidebar)).y, 0)
    expect(await coversTheTop(sidebar, header)).toBe(true)
    expect(await background(header)).toBe(await background(sidebar))

    await toggle.click()
    const hidden = sidebar.getByRole('button', { name: 'Show files' })
    await expect(hidden).toHaveAttribute('aria-expanded', 'false')
    await scrollToEnd(sidebar)
    expect((await box(hidden)).y - (await box(sidebar)).y).toBeCloseTo(offset, 0)
    await expect(hidden).toBeInViewport({ ratio: 1 })
    expect(await background(header)).toBe(await background(sidebar))
  })

  test(`the conversation header stays at the top of the column while it scrolls, with both buttons on one line (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    await page.addInitScript(() => { window.localStorage.setItem('bussola.sidePanelHidden', 'false') })
    await openReview(page)
    const column = page.locator('.side-panel')
    const header = column.locator('.side-panel-header')
    const expand = column.getByRole('button', { name: 'Expand conversation' })
    const hide = column.getByRole('button', { name: 'Hide conversation' })
    await expect(hide).toBeVisible()
    await expect(column.getByText(`Remark ${String(THREADS - 1)}:`)).toBeVisible()
    const expandBefore = await box(expand)
    const hideBefore = await box(hide)

    expect(expandBefore.height).toBe(hideBefore.height)
    expect(expandBefore.height).toBeGreaterThanOrEqual(28)
    expect(expandBefore.y + expandBefore.height / 2).toBeCloseTo(hideBefore.y + hideBefore.height / 2, 1)
    const files = await box(page.getByRole('complementary', { name: 'Files' }).getByRole('button', { name: 'Files' }))
    expect(files.y + files.height / 2).toBeCloseTo(hideBefore.y + hideBefore.height / 2, 1)

    expect(await scrollToEnd(column)).toBeGreaterThan(50)

    expect(await box(expand)).toEqual(expandBefore)
    expect(await box(hide)).toEqual(hideBefore)
    expect((await box(header)).y).toBeCloseTo((await box(column)).y, 0)
    expect(await coversTheTop(column, header)).toBe(true)
    expect(await background(header)).toBe(await background(column))

    await expand.click()
    const dialog = page.getByRole('dialog', { name: 'conversation' })
    const close = dialog.getByRole('button', { name: 'Close' })
    await expect(close).toBeFocused()
    const closeBefore = await box(close)
    await scrollToEnd(dialog)
    expect(await box(close)).toEqual(closeBefore)

    await page.keyboard.press('Escape')
    await expect(expand).toBeFocused()
    expect(await box(expand)).toEqual(expandBefore)
    expect(await box(hide)).toEqual(hideBefore)
  })
}
