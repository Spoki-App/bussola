import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { E2E_TOKEN } from './constants.ts'

let root = ''

function git(repo: string, ...args: string[]) {
  execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
}

function createRepository(name: string): string {
  const repo = join(root, name)
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'e2e@example.com')
  git(repo, 'config', 'user.name', 'E2E Reviewer')
  git(repo, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(repo, 'app.py'), 'def total(items):\n    return 0\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  git(repo, 'checkout', '-q', '-b', 'feature')
  writeFileSync(join(repo, 'app.py'), 'def total(items):\n    return sum(items)\n')
  git(repo, 'commit', '-q', '-am', 'feature')
  return repo
}

async function startReview(page: Page, name: string): Promise<number> {
  const repo = await page.request.post('/api/repos', { data: { path: createRepository(name) } })
  const { id: repoId } = (await repo.json()) as { id: number }
  const review = await page.request.post(`/api/repos/${String(repoId)}/reviews`, { data: { head_ref: 'feature', base_ref: 'main' } })
  return ((await review.json()) as { id: number }).id
}

async function asPullRequest(page: Page, reviewId: number, number: number, state: string) {
  const pull = { number, title: `Fix ${state.toLowerCase()}`, url: `https://github.com/demo/demo/pull/${String(number)}`, author: 'someone', state, description: null }
  await page.route(new RegExp(`/api/reviews/${String(reviewId)}$`), async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...((await response.json()) as Record<string, unknown>), pull_request: pull } })
  })
  await page.route(`**/api/reviews/${String(reviewId)}/forge/sync`, (route) => route.fulfill({ json: { changes: 0, new_commits: false, state } }))
}

function tabOf(page: Page, name: RegExp) {
  return page.getByRole('navigation', { name: 'Open reviews' }).getByRole('listitem').filter({ has: page.getByRole('link', { name }) })
}

async function useScheme(page: Page, colorScheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme })
  await expect.poll(() => page.evaluate(() => document.documentElement.style.colorScheme)).toBe(colorScheme)
}

function markColor(page: Page, name: string) {
  return page.getByRole('img', { name }).evaluate((element) => getComputedStyle(element).color)
}

test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'bussola-e2e-pull-state-'))
})

test.afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

test('a tab and the review header show whether its pull request was merged or closed, in light and dark, and the tab keeps it across a reload', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  const merged = await startReview(page, 'merged-shop')
  const closed = await startReview(page, 'closed-shop')
  const open = await startReview(page, 'open-shop')
  await asPullRequest(page, merged, 41, 'MERGED')
  await asPullRequest(page, closed, 42, 'CLOSED')
  await asPullRequest(page, open, 43, 'OPEN')

  await page.goto(`/reviews/${String(merged)}`)
  await expect(page).toHaveTitle('Merged: merged-shop#41 Fix merged')
  await page.goto(`/reviews/${String(closed)}`)
  await expect(page).toHaveTitle('Closed: closed-shop#42 Fix closed')
  await page.goto(`/reviews/${String(open)}`)
  await expect(page).toHaveTitle('open-shop#43 Fix open')

  const mergedTab = tabOf(page, /merged-shop#41/)
  const closedTab = tabOf(page, /closed-shop#42/)
  const openTab = tabOf(page, /open-shop#43/)
  await expect(mergedTab.getByRole('img', { name: 'Pull request merged' })).toBeVisible()
  await expect(closedTab.getByRole('img', { name: 'Pull request closed' })).toBeVisible()
  await expect(openTab.getByRole('img', { name: /^Pull request/ })).toHaveCount(0)
  await expect(mergedTab.getByRole('img', { name: 'Pull request merged' })).toHaveAttribute('title', 'Pull request merged')

  await useScheme(page, 'light')
  const light = { merged: await markColor(page, 'Pull request merged'), closed: await markColor(page, 'Pull request closed') }
  expect(light.merged).not.toBe(light.closed)
  await useScheme(page, 'dark')
  const dark = { merged: await markColor(page, 'Pull request merged'), closed: await markColor(page, 'Pull request closed') }
  expect(dark.merged).not.toBe(dark.closed)
  expect(dark.merged).not.toBe(light.merged)
  expect(dark.closed).not.toBe(light.closed)

  const badge = page.locator('.review-header .pr-state')
  const badgeColor = () => badge.evaluate((element) => getComputedStyle(element).color)
  await page.goto(`/reviews/${String(merged)}`)
  await expect(badge).toHaveText('merged')
  await expect.poll(badgeColor).toBe(dark.merged)
  await useScheme(page, 'light')
  await expect.poll(badgeColor).toBe(light.merged)
  await page.goto(`/reviews/${String(closed)}`)
  await expect(badge).toHaveText('closed')
  await expect.poll(badgeColor).toBe(light.closed)
  await useScheme(page, 'dark')
  await expect.poll(badgeColor).toBe(dark.closed)
  await page.goto(`/reviews/${String(open)}`)
  await expect(badge).toHaveCount(0)

  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.setViewportSize({ width: 640, height: 800 })
  await page.reload()
  await expect(mergedTab.getByRole('img', { name: 'Pull request merged' })).toBeVisible()
  await expect(closedTab.getByRole('img', { name: 'Pull request closed' })).toBeVisible()
  const markFits = () => mergedTab.evaluate((tab) => {
    const link = tab.querySelector('a')?.getBoundingClientRect()
    const mark = tab.querySelector('[aria-label="Pull request merged"]')?.getBoundingClientRect()
    const box = tab.getBoundingClientRect()
    return link !== undefined && mark !== undefined && mark.left >= link.right && mark.right <= box.right
  })
  await expect.poll(markFits).toBe(true)
})
