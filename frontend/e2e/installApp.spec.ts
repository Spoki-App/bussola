import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

import { expect, test, type Page } from '@playwright/test'

import { E2E_PORT, E2E_TOKEN } from './constants.ts'

const SERVICE_WORKER = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'sw.js')
const DEFAULT_ORIGIN = 'http://127.0.0.1:8765'
const THREAD = '0123456789abcdef0123456789abcdef'

function offlinePage(): string {
  return String(runInNewContext(`${readFileSync(SERVICE_WORKER, 'utf8')}\nOFFLINE_PAGE`, { self: { addEventListener: () => undefined } }))
}

async function serveOfflinePageOnDefaultPort(page: Page) {
  const body = offlinePage()
  await page.route(`${DEFAULT_ORIGIN}/**`, (route) => (route.request().isNavigationRequest() ? route.fulfill({ status: 503, contentType: 'text/html', body }) : route.abort()))
}

test('Chromium can install bussola as an app', async ({ page, context }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await expect(page.getByRole('heading', { name: 'demo' })).toBeVisible()

  const devtools = await context.newCDPSession(page)
  const { errors } = await devtools.send('Page.getAppManifest')
  const { installabilityErrors } = await devtools.send('Page.getInstallabilityErrors')

  expect(errors).toEqual([])
  expect(installabilityErrors.filter((error) => error.errorId !== 'in-incognito')).toEqual([])
})

test('the app explains how to start bussola while the server is down, then reloads', async ({ page, context }) => {
  await page.goto(`/?token=${E2E_TOKEN}`)
  await page.evaluate(() => navigator.serviceWorker.ready)

  await context.setOffline(true)
  await page.reload()

  await expect(page.getByRole('heading', { name: 'bussola is not running' })).toBeVisible()
  await expect(page.getByText('If you opened bussola from a pull request link')).toContainText('open that link again: it starts bussola. No terminal is needed.')
  await expect(page.getByText(`bussola serve --port ${String(E2E_PORT)}`)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Start bussola' })).toHaveCount(0)
  await expect(page.getByText('bussola install-handler')).toHaveCount(0)

  let otherServerAnswers = 0
  await page.evaluate(() => Object.assign(window, { notReloaded: true }))
  await page.route('**/api/health', (route) => {
    otherServerAnswers += 1
    return route.fulfill({ json: { status: 'ok' } })
  })
  await expect.poll(() => otherServerAnswers, { timeout: 5000 }).toBeGreaterThan(1)
  expect(await page.evaluate(() => 'notReloaded' in window)).toBe(true)
  await page.unroute('**/api/health')

  await context.setOffline(false)

  await expect(page.getByRole('heading', { name: 'demo' })).toBeVisible()
})

test('on the default port the not-running page starts bussola first, with a link back to the same page', async ({ page }) => {
  await serveOfflinePageOnDefaultPort(page)
  await page.goto(`${DEFAULT_ORIGIN}/github.com/acme/shop/pull/482/files?path=src/app.py&line=42&thread=${THREAD}`)

  const start = page.getByRole('link', { name: 'Start bussola' })
  await expect(start).toHaveAttribute('href', `bussola://review?repo=acme/shop&pr=482&path=src/app.py&line=42&thread=${THREAD}`)
  await expect(page.getByText("If it doesn't work, run bussola install-handler once in a terminal, then press the button again.")).toBeVisible()
  expect(await page.locator('main').innerText()).toMatch(
    /^bussola is not running\s+Start bussola\s+If it doesn't work.+\s+If you opened bussola from a pull request link.+\s+Otherwise start it in a terminal with bussola serve\.\s+This page reloads by itself once bussola is running\.$/,
  )

  await page.emulateMedia({ colorScheme: 'light' })
  await expect(start).toHaveCSS('background-color', 'rgb(41, 82, 204)')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(start).toHaveCSS('background-color', 'rgb(138, 171, 255)')
})

test('the start button leaves out what a bussola link does not accept, and opens the home page elsewhere', async ({ page }) => {
  await serveOfflinePageOnDefaultPort(page)
  const start = page.getByRole('link', { name: 'Start bussola' })

  await page.goto(`${DEFAULT_ORIGIN}/github.com/acme/shop/pull/482?line=42&thread=nope&comment=123`)
  await expect(start).toHaveAttribute('href', 'bussola://review?repo=acme/shop&pr=482&comment=123')

  await page.goto(`${DEFAULT_ORIGIN}/github.com/acme/shop/pull/482?path=../secret&line=7`)
  await expect(start).toHaveAttribute('href', 'bussola://review?repo=acme/shop&pr=482')

  for (const path of ['/', '/?add_repo=x', '/reviews/abc', '/reviews/3/units']) {
    await page.goto(`${DEFAULT_ORIGIN}${path}`)
    await expect(start).toHaveAttribute('href', 'bussola://')
  }
})

test('on a review page the start button reopens that review, with its focus and anchor', async ({ page }) => {
  await serveOfflinePageOnDefaultPort(page)
  const start = page.getByRole('link', { name: 'Start bussola' })

  await page.goto(`${DEFAULT_ORIGIN}/reviews/42#unit-7`)
  await expect(start).toHaveAttribute('href', 'bussola://reviews/42#unit-7')

  await page.goto(`${DEFAULT_ORIGIN}/reviews/42`)
  await expect(start).toHaveAttribute('href', 'bussola://reviews/42')

  await page.goto(`${DEFAULT_ORIGIN}/reviews/42?path=src/app.py&line=42&thread=${THREAD}&comment=123&code=${THREAD}&token=secret#unit-7`)
  await expect(start).toHaveAttribute('href', `bussola://reviews/42?path=src/app.py&line=42&thread=${THREAD}&comment=123&code=${THREAD}#unit-7`)

  await page.goto(`${DEFAULT_ORIGIN}/reviews/42?line=42&code=nope#unit-7%22onclick`)
  await expect(start).toHaveAttribute('href', 'bussola://reviews/42')
})

test('the address a review link opens signs in and keeps the review anchor', async ({ page }) => {
  await page.goto(`/reviews/999?token=${E2E_TOKEN}#unit-7`)

  await expect(page).toHaveURL(/\/reviews\/999#unit-7$/)
})
