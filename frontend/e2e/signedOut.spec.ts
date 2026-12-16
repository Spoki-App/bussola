import { expect, test } from '@playwright/test'

import { E2E_TOKEN } from './constants.ts'

const SIGNED_OUT = 'This window is signed out of bussola'

test('a signed-out window says how to sign in and recovers once the token link is opened in another tab', async ({ page, context }) => {
  await page.goto('/')
  const notice = page.getByRole('alert').filter({ hasText: SIGNED_OUT })
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('bussola open-link bussola://')
  await expect(page.getByRole('heading', { name: 'demo' })).toBeHidden()

  const other = await context.newPage()
  await other.goto(`/?token=${E2E_TOKEN}`)

  await expect(notice).toBeHidden()
  await expect(page.getByRole('heading', { name: 'demo' })).toBeVisible()
})

test('a request carrying the token signs the window in, as a bussola:// link opened in the app does', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('alert').filter({ hasText: SIGNED_OUT })).toBeVisible()

  await page.evaluate(async (token) => { await fetch(`/api/health?token=${token}`, { credentials: 'same-origin' }) }, E2E_TOKEN)

  await expect(page.getByRole('alert').filter({ hasText: SIGNED_OUT })).toBeHidden()
  await expect(page.getByRole('heading', { name: 'demo' })).toBeVisible()
})
