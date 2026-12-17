import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { expect, test, type Page } from '@playwright/test'

import { E2E_TOKEN } from './constants.ts'

const TWO_FUNCTIONS = 'def first():\n    return 1\n\n\ndef second():\n    return 2\n'
const BASE_FILES = { 'pkg/a.py': TWO_FUNCTIONS, 'pkg/b.py': TWO_FUNCTIONS, 'settings.ini': 'name = demo\nport = 80\n' }
const FEATURE_FILES = {
  'pkg/a.py': TWO_FUNCTIONS.replace('return 1', 'return 10').replace('return 2', 'return 20'),
  'pkg/b.py': TWO_FUNCTIONS.replace('return 1', 'return 11'),
  'settings.ini': 'name = demo\nport = 8080\ndebug = true\n',
}

let root = ''

function git(repo: string, ...args: string[]) {
  execFileSync('git', args, { cwd: repo, stdio: 'ignore' })
}

function commit(repo: string, files: Record<string, string>, message: string) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true })
    writeFileSync(join(repo, path), content)
  }
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', message)
}

function createRepository(name: string): string {
  const repo = join(root, name)
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 'e2e@example.com')
  git(repo, 'config', 'user.name', 'E2E Reviewer')
  git(repo, 'config', 'commit.gpgsign', 'false')
  commit(repo, BASE_FILES, 'base')
  git(repo, 'checkout', '-q', '-b', 'bulk')
  commit(repo, FEATURE_FILES, 'feature')
  return repo
}

async function openReview(page: Page, name: string) {
  await page.goto(`/?token=${E2E_TOKEN}`)
  const repo = await page.request.post('/api/repos', { data: { path: createRepository(name) } })
  const { id: repoId } = (await repo.json()) as { id: number }
  const review = await page.request.post(`/api/repos/${String(repoId)}/reviews`, { data: { head_ref: 'bulk', base_ref: 'main' } })
  const { id: reviewId } = (await review.json()) as { id: number }
  await page.goto(`/reviews/${String(reviewId)}`)
  await expect(page.locator('article.unit-card')).toHaveCount(4)
}

test.beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'bussola-e2e-bulk-'))
})

test.afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

test('select a folder and some units, approve them in one step, then revoke them, approved lines included', async ({ page }) => {
  await openReview(page, 'bulk-approve')
  const files = page.getByRole('complementary', { name: 'Files' })
  const bar = page.getByRole('toolbar', { name: 'Selected units' })
  const progress = page.getByRole('progressbar', { name: 'Review progress' })

  await files.getByRole('checkbox', { name: 'Select folder pkg' }).check()
  await expect(bar).toContainText('3 units selected')
  await expect(page.getByRole('checkbox', { name: 'Select the units of pkg/a.py' })).toBeChecked()

  await page.getByRole('checkbox', { name: 'Select second' }).first().uncheck()
  await expect(files.getByRole('checkbox', { name: 'Select folder pkg' })).toHaveJSProperty('indeterminate', true)
  await bar.getByRole('button', { name: 'Approve (2)' }).click()

  await expect(page.getByRole('status')).toHaveText(/Approved 2 units\./)
  await expect(bar).toBeHidden()
  await expect(progress).toHaveAttribute('aria-valuenow', '50')

  const settings = page.locator('article.unit-card', { hasText: 'Whole file' })
  await settings.locator('td.diff-code-insert', { hasText: 'debug = true' }).click()
  await settings.getByRole('button', { name: 'Approve selection (1)' }).click()
  await expect(settings.getByText('1/3 lines approved')).toBeVisible()

  await page.getByRole('checkbox', { name: 'Select the units of settings.ini' }).check()
  await page.getByRole('checkbox', { name: 'Select the units of pkg/a.py' }).check()
  await expect(bar).toContainText('3 units selected')
  await expect(bar.getByRole('button', { name: 'Approve (2)' })).toBeEnabled()
  await bar.getByRole('button', { name: 'Revoke (2)' }).click()

  await expect(page.getByRole('status')).toHaveText(/Revoked your approval of 2 units\./)
  await expect(progress).toHaveAttribute('aria-valuenow', '25')
  await expect(settings.getByText('1/3 lines approved')).toBeHidden()
})

test('x selects the focused unit, a approves the selection and Esc clears it', async ({ page }) => {
  await openReview(page, 'bulk-keys')
  const bar = page.getByRole('toolbar', { name: 'Selected units' })

  await page.keyboard.press('x')
  await page.keyboard.press('j')
  await page.keyboard.press('x')
  await expect(bar).toContainText('2 units selected')
  await page.keyboard.press('Escape')
  await expect(bar).toBeHidden()

  await page.keyboard.press('x')
  await page.keyboard.press('a')
  await expect(page.getByRole('status')).toHaveText(/Approved 1 unit\./)
  await expect(page.getByRole('progressbar', { name: 'Review progress' })).toHaveAttribute('aria-valuenow', '25')
})

test('a checkbox shows while the mouse is on its unit or row, when ticked and when focused', async ({ page }) => {
  await openReview(page, 'bulk-hover')
  const files = page.getByRole('complementary', { name: 'Files' })
  const folder = files.getByRole('checkbox', { name: 'Select folder pkg' })
  const treeFile = files.getByRole('checkbox', { name: 'Select file pkg/a.py' })
  const fileHeader = page.getByRole('checkbox', { name: 'Select the units of pkg/a.py' })
  const unit = page.locator('article.unit-card').first()
  const unitBox = unit.getByRole('checkbox')
  const all = [folder, treeFile, fileHeader, unitBox]
  const expectShown = async (...shown: typeof all) => {
    for (const box of all) {
      await expect(box).toHaveCSS('opacity', shown.includes(box) ? '1' : '0')
    }
  }
  const leave = () => page.mouse.move(0, 0)

  await leave()
  await expectShown()
  await files.getByRole('button', { name: 'pkg', exact: true }).hover()
  await expectShown(folder)
  await files.getByRole('button', { name: /^a\.py/ }).hover()
  await expectShown(treeFile)
  await page.getByRole('heading', { name: 'pkg/a.py' }).hover()
  await expectShown(fileHeader)
  await unit.locator('.unit-body').hover()
  await expectShown(unitBox)

  await unitBox.check()
  await leave()
  await expectShown(...all)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Settings', exact: true }).focus()
  await expectShown()

  await files.getByRole('button', { name: 'pkg', exact: true }).focus()
  await page.keyboard.press('Shift+Tab')
  await expect(folder).toBeFocused()
  await expectShown(folder)
})
