import { expect, test, type Page } from '@playwright/test'

import { E2E_TOKEN } from './constants.ts'

function demoReviewLink(page: Page) {
  return page.locator('section.repo', { has: page.getByRole('heading', { name: 'demo', exact: true }) }).getByRole('link', { name: /feature\s+into\s+main/ })
}

test('review a branch: open it, approve a unit and comment on a line', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await expect(page.getByRole('heading', { name: 'demo' })).toBeVisible()

  await page.locator('section.repo', { has: page.getByRole('heading', { name: 'demo' }) }).getByRole('button', { name: 'New review' }).click()
  await page.getByRole('button', { name: 'Start review' }).click()
  await expect(page.getByRole('heading', { name: /feature\s+into\s+main/ })).toBeVisible()

  const card = page.locator('article.unit-card', { hasText: 'total' })
  await card.getByRole('button', { name: 'Approve', exact: true }).click()
  await expect(card.getByText('Approved', { exact: true })).toBeVisible()
  await expect(page.getByRole('progressbar', { name: 'Review progress' })).toHaveAttribute('aria-valuenow', '100')
  await expect(card.getByRole('button', { name: 'Expand unit' })).toBeVisible()

  await card.getByRole('button', { name: 'Expand unit' }).click()
  await card.locator('td.diff-gutter', { hasText: /^2$/ }).first().click()
  await card.getByPlaceholder('Leave a comment (Markdown)').fill('Is `len` needed here?')
  await card.getByRole('button', { name: 'Start thread' }).click()

  await expect(card.getByTestId('thread')).toContainText('Is len needed here?')
  await expect(card.getByText('1 open thread')).toBeVisible()
})

test('narrow screens show the files above the units, which stay visible and hoverable', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 })
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()

  const sidebar = page.getByRole('complementary', { name: 'Files' })
  const card = page.locator('article.unit-card', { hasText: 'total' })
  await expect(card).toBeVisible()
  await card.locator('.unit-header').hover({ timeout: 5000 })

  const sidebarBox = await sidebar.boundingBox()
  const cardBox = await card.boundingBox()
  expect(sidebarBox && cardBox && sidebarBox.y + sidebarBox.height <= cardBox.y).toBe(true)
  expect(sidebarBox?.height).toBeLessThan(800)
})

test('a review link with a path and line expands and focuses the unit containing that line', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  const href = await demoReviewLink(page).getAttribute('href')

  await page.goto(`${href ?? ''}?path=app.py&line=2`)

  const card = page.locator('article.unit-card', { hasText: 'total' })
  await expect(card).toHaveClass(/focused/)
  await expect(card.getByRole('button', { name: 'Collapse unit' })).toBeVisible()
})

test('a review link with a thread opens its collapsed unit and shows the thread', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  const href = (await demoReviewLink(page).getAttribute('href')) ?? ''
  await page.goto(href)
  const card = page.locator('article.unit-card', { hasText: 'total' })
  await card.getByRole('button', { name: 'Expand unit' }).click()
  const threadId = (await card.getByTestId('thread').getAttribute('id')) ?? ''

  await page.goto(`${href}?thread=${threadId.replace(/^thread-/, '')}`)

  await expect(card.getByRole('button', { name: 'Collapse unit' })).toBeVisible()
  await expect(page.locator(`#${threadId}`)).toBeInViewport()
})

test('a link to the review already open is applied too', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()
  const card = page.locator('article.unit-card', { hasText: 'total' })
  await expect(card.getByRole('button', { name: 'Expand unit' })).toBeVisible()

  await page.evaluate("history.pushState(null, '', location.pathname + '?path=app.py&line=2'); dispatchEvent(new Event('bussola:navigate'))")

  await expect(card).toHaveClass(/focused/)
  await expect(card.getByRole('button', { name: 'Collapse unit' })).toBeVisible()
  await expect(page).toHaveURL(/\/reviews\/\d+$/)

  for (const query of ['?path=missing.py', '?path=missing.py', '?path=app.py&line=2']) {
    await page.evaluate(`history.pushState(null, '', location.pathname + '${query}'); dispatchEvent(new Event('bussola:navigate'))`)
    await expect(page).toHaveURL(/\/reviews\/\d+$/)
  }
})

test('a pull request link of an unknown repository opens the add repository flow prefilled', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)

  await page.goto('/github.com/acme/no-such-repository/pull/7?path=app.py&line=2')

  await expect(page.getByRole('heading', { name: 'Add acme/no-such-repository' })).toBeVisible()
  await expect(page.getByText('git clone https://github.com/acme/no-such-repository.git')).toBeVisible()
  expect(new URL(page.url()).searchParams.get('add_repo')).toBe('/github.com/acme/no-such-repository/pull/7?path=app.py&line=2')

  await page.getByRole('button', { name: 'Browse...' }).first().click()

  await expect(page.getByRole('dialog', { name: 'Add a repository' })).toBeVisible()
  await expect(page.getByLabel('Filter repositories')).toHaveValue('no-such-repository')
})

test('modals fit their content in the middle of the window and scroll inside past 90% of its height', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)

  const open = (className: string, lines: number) =>
    page.evaluate(
      ({ className, lines }) => {
        document.querySelector('dialog')?.remove()
        const dialog = document.createElement('dialog')
        dialog.className = className
        dialog.append(...Array.from({ length: lines }, () => Object.assign(document.createElement('div'), { textContent: 'Line' })))
        document.body.append(dialog)
        dialog.showModal()
        const box = dialog.getBoundingClientRect()
        return {
          shareOfWindow: box.height / window.innerHeight,
          offCenter: Math.abs(box.top - (window.innerHeight - box.bottom)),
          scrolls: dialog.scrollHeight > dialog.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(dialog).overflowY),
        }
      },
      { className, lines },
    )

  for (const className of ['picker', 'picker submit-review-dialog', 'picker ai-notice']) {
    await test.step(className, async () => {
      const short = await open(className, 2)
      expect(short.shareOfWindow).toBeLessThan(0.5)
      expect(short.offCenter).toBeLessThan(2)

      const tall = await open(className, 200)
      expect(tall.shareOfWindow).toBeLessThanOrEqual(0.9)
      expect(tall.offCenter).toBeLessThan(2)
      expect(tall.scrolls).toBe(true)
    })
  }
})

test('the header of an open unit stays below the file header while its diff scrolls past', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 260 })
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()
  const card = page.locator('article.unit-card', { hasText: 'total' })
  await card.getByRole('button', { name: 'Expand unit' }).click()
  await expect(card.getByTestId('thread')).toBeVisible()
  const fileHeader = page.locator('.file-header').first()

  await card.evaluate((element) => { window.scrollBy(0, element.getBoundingClientRect().top - 20) })

  const fileHeaderBox = await fileHeader.boundingBox()
  const unitHeaderBox = await card.locator('.unit-header').boundingBox()
  const cardBox = await card.boundingBox()
  expect(cardBox && fileHeaderBox && cardBox.y < fileHeaderBox.y + fileHeaderBox.height).toBe(true)
  expect(unitHeaderBox?.y).toBeCloseTo((fileHeaderBox?.y ?? 0) + (fileHeaderBox?.height ?? 0), 0)
})

test('the top bar and its tabs stay in view, with the file headers below it, while the units scroll', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 260 })
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()
  const card = page.locator('article.unit-card', { hasText: 'total' })
  await card.getByRole('button', { name: 'Expand unit' }).click()
  await expect(card.getByTestId('thread')).toBeVisible()
  const tabs = page.getByRole('navigation', { name: 'Open reviews' })
  await expect(tabs.getByRole('listitem')).toHaveCount(1)

  await card.evaluate((element) => { window.scrollBy(0, element.getBoundingClientRect().top - 20) })

  const topbarBox = await page.locator('.topbar').boundingBox()
  const fileHeaderBox = await page.locator('.file-header').first().boundingBox()
  const cardBox = await card.boundingBox()
  expect(cardBox && fileHeaderBox && cardBox.y < fileHeaderBox.y + fileHeaderBox.height).toBe(true)
  expect(topbarBox?.y).toBe(0)
  await expect(tabs).toBeInViewport()
  expect(fileHeaderBox?.y).toBeCloseTo(topbarBox?.height ?? 0, 0)
})

test('the unit filters sit in the files bar, and above the units while it is hidden', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()
  const sidebar = page.getByRole('complementary', { name: 'Files' })
  const search = page.getByRole('searchbox', { name: 'Find units by module, name or path' })

  await expect(sidebar.getByRole('tablist', { name: 'Filter units' })).toBeVisible()
  await expect(sidebar.getByRole('tablist', { name: 'Diff layout' })).toBeVisible()
  await search.fill('total')

  await sidebar.getByRole('button', { name: 'Files' }).click()

  await expect(sidebar.getByRole('tablist', { name: 'Filter units' })).toHaveCount(0)
  await expect(page.locator('.review-summary').getByRole('tablist', { name: 'Filter units' })).toBeVisible()
  await expect(search).toHaveValue('total')
})

test('the conversation toggle sits on the right, and the hidden panel leaves no horizontal scroll', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()
  const panel = page.locator('.side-panel')
  const gapToRight = async (name: RegExp) => {
    const toggle = await panel.getByRole('button', { name }).boundingBox()
    const box = await panel.boundingBox()
    return (box?.x ?? 0) + (box?.width ?? 0) - (toggle?.x ?? 0) - (toggle?.width ?? 0)
  }
  const overflow = () =>
    page.evaluate(() => {
      const bar = document.querySelector('.side-panel')
      const root = document.documentElement
      return Math.max(root.scrollWidth - root.clientWidth, bar ? bar.scrollWidth - bar.clientWidth : 0)
    })

  expect(await gapToRight(/^Hide conversation/)).toBeLessThanOrEqual(16)
  await page.keyboard.press('t')

  for (const width of [1500, 1000, 600]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(panel.getByRole('button', { name: /^Show conversation/ })).toBeInViewport()
    expect(await gapToRight(/^Show conversation/)).toBeLessThanOrEqual(4)
    expect(await overflow()).toBe(0)
  }

  await page.setViewportSize({ width: 1000, height: 900 })
  await panel.getByRole('button', { name: /^Show conversation/ }).click()
  await expect(panel.getByRole('button', { name: /^Hide conversation/ })).toBeInViewport()
  expect(await gapToRight(/^Hide conversation/)).toBeLessThanOrEqual(16)
})

test('the conversation panel opens in a centered full-height window and comes back to the column', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()
  const column = page.locator('.side-panel')
  const columnWidth = (await column.boundingBox())?.width ?? 0

  await column.getByRole('button', { name: 'Expand conversation' }).click()

  const dialog = page.getByRole('dialog', { name: 'conversation' })
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused()
  const box = await dialog.boundingBox()
  const viewport = page.viewportSize()
  expect(box?.y).toBe(0)
  expect(box?.height).toBe(viewport?.height)
  expect(box?.width).toBeGreaterThan(columnWidth * 2)
  expect(Math.abs((box?.x ?? 0) * 2 + (box?.width ?? 0) - (viewport?.width ?? 0))).toBeLessThanOrEqual(1)

  await page.keyboard.press('Escape')

  await expect(dialog).toHaveCount(0)
  await expect(column.getByRole('button', { name: 'Expand conversation' })).toBeFocused()
  expect((await column.boundingBox())?.width).toBe(columnWidth)
})

test('the unit filter and the diff layout are kept after a reload and in a new tab', async ({ page, context }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()
  const sidebar = (on: typeof page) => on.getByRole('complementary', { name: 'Files' })
  await sidebar(page).getByRole('tablist', { name: 'Filter units' }).getByRole('tab', { name: 'To review' }).click()
  await sidebar(page).getByRole('tablist', { name: 'Diff layout' }).getByRole('tab', { name: 'Unified' }).click()

  for (const view of [page, await context.newPage()]) {
    await (view === page ? view.reload() : view.goto(page.url()))
    await expect(sidebar(view).getByRole('tablist', { name: 'Filter units' }).getByRole('tab', { name: 'To review' })).toHaveAttribute('aria-selected', 'true')
    await expect(sidebar(view).getByRole('tablist', { name: 'Diff layout' }).getByRole('tab', { name: 'Unified' })).toHaveAttribute('aria-selected', 'true')
  }
})

test('the wrap button of an open unit turns line wrap off and on, and split view then scrolls each side on its own', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).click()
  const layout = page.getByRole('complementary', { name: 'Files' }).getByRole('tablist', { name: 'Diff layout' })
  const card = page.locator('article.unit-card', { hasText: 'total' })
  await card.getByRole('button', { name: 'Expand unit' }).click()
  const wrap = card.getByRole('button', { name: 'Wrap long lines' })

  await layout.getByRole('tab', { name: 'Unified' }).click()
  await card.hover()
  await expect(wrap).toHaveCSS('opacity', '1')
  await expect(wrap).toHaveAttribute('aria-pressed', 'true')

  await wrap.click()
  await expect(page.locator('html')).toHaveAttribute('data-diff-wrap', 'off')
  await expect(wrap).toHaveAttribute('aria-pressed', 'false')

  await layout.getByRole('tab', { name: 'Split' }).click()
  await expect(card.locator('.split-scroll table.diff-split')).toBeVisible()
  await expect(card.locator('table.diff-split td.diff-code').first()).toHaveCSS('white-space', 'pre')

  await card.hover()
  await wrap.click()
  await expect(page.locator('html')).toHaveAttribute('data-diff-wrap', 'on')
  await expect(card.locator('.split-scroll')).toHaveCount(0)
})

test('the window title names the open review and goes back to bussola elsewhere', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await expect(page).toHaveTitle('bussola')

  await demoReviewLink(page).click()
  await expect(page).toHaveTitle('demo feature')

  await page.getByRole('link', { name: 'demo', exact: true }).click()
  await expect(page).toHaveTitle('bussola')
})

test('settings open with the search focused, move between categories with the arrow keys and close with Esc', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await page.getByRole('button', { name: 'Settings' }).click()

  const dialog = page.getByRole('dialog', { name: 'Settings' })
  await expect(dialog.getByRole('searchbox', { name: 'Search settings' })).toBeFocused()

  await dialog.getByRole('button', { name: 'Pull requests' }).focus()
  await page.keyboard.press('ArrowDown')
  await expect(dialog.getByRole('button', { name: 'Repositories' })).toBeFocused()
  await expect(dialog.getByRole('heading', { name: 'Add repository' })).toBeVisible()

  await dialog.getByRole('searchbox', { name: 'Search settings' }).fill('wrap')
  await expect(dialog.getByRole('heading', { name: 'Line wrap' })).toBeVisible()

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

test('a thread replies from a collapsed field, and the conversation lists line comments to jump to', async ({ page }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await demoReviewLink(page).first().click()
  const card = page.locator('article.unit-card', { hasText: 'total' })
  await card.getByRole('button', { name: 'Expand unit' }).click()
  await card.locator('td.diff-gutter', { hasText: /^3$/ }).first().click()
  await card.getByPlaceholder('Leave a comment (Markdown)').fill('Collapsed reply check')
  await card.getByRole('button', { name: 'Start thread' }).click()

  const thread = card.getByTestId('thread').filter({ hasText: 'Collapsed reply check' })
  await expect(thread.getByRole('button', { name: 'Reply' })).toHaveCount(0)
  await thread.getByRole('textbox', { name: 'Reply' }).click()
  await thread.getByRole('textbox', { name: 'Reply (Markdown)' }).fill('Done')
  await thread.getByRole('button', { name: 'Reply' }).click()
  await expect(thread).toContainText('2 comments')
  await expect(thread.getByRole('textbox', { name: 'Reply' })).toHaveAttribute('placeholder', 'Reply...')

  const panel = page.locator('.thread-panel')
  await panel.getByRole('tab', { name: 'Code' }).click()
  await expect(panel.getByText(/Collapsed reply check/)).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'Review' })).toHaveCount(0)

  const item = panel.locator('.thread-jumps li', { hasText: 'Collapsed reply check' })
  const commented = item.locator('.code-preview-line.target')
  await expect(commented).toHaveCount(1)
  const commentedText = await commented.textContent()
  await card.getByRole('button', { name: 'Collapse unit' }).click()
  await item.getByRole('button', { name: /:3\)$/ }).click()
  const target = card.locator('tr:is(.row-target, .row-target-new)')
  await expect(target).toHaveCount(1)
  await expect(target).toContainText((commentedText ?? '').trim())
  await expect(target).toBeInViewport()
})
