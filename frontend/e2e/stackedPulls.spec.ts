import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { E2E_TOKEN } from './constants.ts'

const PARTS = [
  { number: 51, branch: 'tokens', title: 'feat: tokenize the input' },
  { number: 52, branch: 'parser', title: 'feat: parse the tokens' },
  { number: 53, branch: 'printer', title: 'feat: print the tree' },
]

let root = ''

function git(repo: string, ...args: string[]) {
  execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
}

function createStackedRepository(): string {
  const repo = mkdtempSync(join(root, 'stack-shop-'))
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'e2e@example.com')
  git(repo, 'config', 'user.name', 'E2E Reviewer')
  git(repo, 'config', 'commit.gpgsign', 'false')
  writeFileSync(join(repo, 'app.py'), 'def run():\n    return 0\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  PARTS.forEach((part, index) => {
    git(repo, 'checkout', '-q', '-b', part.branch)
    writeFileSync(join(repo, `${part.branch}.py`), `def ${part.branch}():\n    return ${String(index)}\n`)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', part.title)
  })
  return repo
}

interface Opened {
  repoId: number
  reviews: number[]
}

async function openStackedReviews(page: Page): Promise<Opened> {
  const repo = await page.request.post('/api/repos', { data: { path: createStackedRepository() } })
  const { id: repoId } = (await repo.json()) as { id: number }
  const reviews: number[] = []
  for (const [index, part] of PARTS.entries()) {
    const base = index === 0 ? 'main' : PARTS[index - 1].branch
    const review = await page.request.post(`/api/repos/${String(repoId)}/reviews`, { data: { head_ref: part.branch, base_ref: base } })
    reviews.push(((await review.json()) as { id: number }).id)
  }
  return { repoId, reviews }
}

function pullOf(part: (typeof PARTS)[number]) {
  return { number: part.number, title: part.title, url: `https://github.com/demo/demo/pull/${String(part.number)}`, author: 'someone', state: 'OPEN', description: null }
}

async function asStackedPullRequests(page: Page, { repoId, reviews }: Opened, stacked: () => number[]) {
  let printerStarted = false
  for (const [index, part] of PARTS.entries()) {
    const reviewId = reviews[index]
    await page.route(new RegExp(`/api/reviews/${String(reviewId)}$`), async (route) => {
      const response = await route.fetch()
      await route.fulfill({ response, json: { ...((await response.json()) as Record<string, unknown>), pull_request: pullOf(part) } })
    })
    await page.route(`**/api/reviews/${String(reviewId)}/forge/sync`, (route) => route.fulfill({ json: { changes: 0, new_commits: false, state: 'OPEN' } }))
    await page.route(`**/api/reviews/${String(reviewId)}/forge/stack`, (route) => {
      const numbers = stacked()
      const pulls = numbers.map((number, position) => {
        const at = PARTS.findIndex((known) => known.number === number)
        return { number, title: PARTS[at].title, url: '', position: position + 1, review_id: number === 53 && !printerStarted ? null : reviews[at] }
      })
      return route.fulfill({ json: numbers.includes(part.number) ? { number: 4, repository: 'demo/demo', pulls } : null })
    })
  }
  await page.route(`**/api/repos/${String(repoId)}/pulls/53/review`, async (route) => {
    printerStarted = true
    const response = await route.fetch({ url: route.request().url().replace(/\/repos\/.*$/, `/reviews/${String(reviews[2])}`), method: 'GET' })
    await route.fulfill({ response, status: 201, json: { ...((await response.json()) as Record<string, unknown>), pull_request: pullOf(PARTS[2]) } })
  })
}

function tabBar(page: Page) {
  return page.getByRole('navigation', { name: 'Open reviews' })
}

test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'bussola-e2e-stack-'))
})

test.afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

test('opening a stacked pull request opens its whole stack as one ordered group, kept in step with the stack', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  const opened = await openStackedReviews(page)
  let stacked = [51, 52, 53]
  await asStackedPullRequests(page, opened, () => stacked)

  await page.goto(`/reviews/${String(opened.reviews[1])}`)

  const tabs = tabBar(page).locator('li.review-tab > a')
  await expect(tabs).toHaveText([/^1\/3 stack-shop-\w+#51 feat: tokenize the input$/, /^2\/3 .*#52 feat: parse the tokens$/, /^3\/3 .*#53 feat: print the tree$/])
  await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'page')
  await expect(page).toHaveURL(new RegExp(`/reviews/${String(opened.reviews[1])}$`))
  const group = tabBar(page).getByRole('button', { name: 'Group feat: tokenize the input, 3 tabs' })
  await expect(group).toHaveText('feat: tokenize the input')
  await expect(tabBar(page).locator('li.review-tab-group')).toHaveCount(1)

  await page.goto(`/reviews/${String(opened.reviews[2])}`)
  await expect(tabs).toHaveCount(3)
  await expect(tabBar(page).locator('li.review-tab-group')).toHaveCount(1)
  await expect(tabs.nth(2)).toHaveAttribute('aria-current', 'page')

  stacked = [52, 53]
  await page.reload()
  await expect(tabs).toHaveText([/^stack-shop-\w+#51 feat: tokenize the input$/, /^1\/2 .*#52 feat: parse the tokens$/, /^2\/2 .*#53 feat: print the tree$/])
  await expect(tabBar(page).getByRole('button', { name: 'Group feat: tokenize the input, 2 tabs' })).toBeVisible()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})
