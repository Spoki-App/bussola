import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ComponentProps } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AiStatus } from '../api/types'
import { AiActionButton } from './AiActionButton'

const LOCAL: AiStatus = {
  configured: true,
  provider: 'openai-compatible',
  label: 'OpenAI-compatible endpoint',
  model: 'qwen2.5-coder',
  endpoint: 'http://localhost:11434/v1',
  api_key_env: null,
  api_key_set: false,
  problem: null,
  config_file: null,
  target: 'openai-compatible|qwen2.5-coder|http://localhost:11434/v1',
  operations: [],
}

function renderButton(status: AiStatus, onRun = vi.fn(), later: AiStatus | null = status, props: Partial<ComponentProps<typeof AiActionButton>> = {}) {
  let calls = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(() => {
      calls += 1
      if (calls > 1 && later === null) {
        return Promise.resolve(Response.json({ detail: 'Server error' }, { status: 500 }))
      }
      return Promise.resolve(Response.json(calls === 1 ? status : later))
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AiActionButton repoId={3} label="Describe" onRun={onRun} {...props} />
    </QueryClientProvider>,
  )
  return onRun
}

describe('AiActionButton', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new Event('close'))
    }
  })

  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('is hidden when no provider is configured', async () => {
    renderButton({ ...LOCAL, configured: false, provider: null, label: null, target: null })

    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(screen.queryByRole('button', { name: 'Describe' })).toBeNull()
  })

  it('is disabled with the reason when the status cannot be read', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ detail: 'Repository 3 not found' }, { status: 404 }))))
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <AiActionButton repoId={3} label="Describe" onRun={vi.fn()} />
      </QueryClientProvider>,
    )

    const button = await screen.findByRole('button', { name: 'Describe' })

    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('Could not check the AI provider: Repository 3 not found')
  })

  it('is disabled with the reason when the repository configuration is invalid', async () => {
    renderButton({ ...LOCAL, configured: false, provider: null, label: null, target: null, problem: 'Invalid configuration in /repo/.bussola.toml' })

    const button = await screen.findByRole('button', { name: 'Describe' })

    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('Invalid configuration in /repo/.bussola.toml')
  })

  it('is disabled with the reason when the provider cannot be used', async () => {
    const onRun = renderButton({ ...LOCAL, problem: 'Set model in the [ai] section of the configuration' })

    const button = await screen.findByRole('button', { name: 'Describe' })

    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('Set model in the [ai] section of the configuration')
    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onRun).not.toHaveBeenCalled()
  })

  it('shows why the provider cannot be used when the pointer is over the disabled button', async () => {
    const problem = 'This version of Claude Code has no --safe-mode. Update it with claude update.'
    renderButton({ ...LOCAL, problem })

    const button = await screen.findByRole('button', { name: 'Describe' })
    expect(screen.queryByRole('tooltip')).toBeNull()

    fireEvent.mouseEnter(button.parentElement as HTMLElement)

    expect(screen.getByRole('tooltip')).toHaveTextContent(problem)
    expect(button).not.toHaveAttribute('title')

    fireEvent.mouseLeave(button.parentElement as HTMLElement)

    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('offers a marker next to the disabled button that shows the reason on focus and on click', async () => {
    const problem = 'The claude command is not on PATH. Install Claude Code and run claude once to sign in.'
    renderButton({ ...LOCAL, problem }, vi.fn(), LOCAL, { icon: <svg data-testid="icon" />, title: 'Ask the AI provider' })

    const marker = await screen.findByRole('button', { name: 'Why Describe is unavailable' })
    expect(marker).toBeEnabled()
    expect(marker).toHaveAccessibleDescription(problem)
    expect(screen.getByRole('button', { name: 'Describe' })).toBeDisabled()

    fireEvent.focus(marker)
    expect(screen.getByRole('tooltip')).toHaveTextContent(problem)
    fireEvent.keyDown(marker, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.blur(marker)

    fireEvent.click(marker)
    expect(screen.getByRole('tooltip')).toHaveTextContent(problem)
    expect(marker).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(marker)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('shows no reason when the button is disabled only by its own state', async () => {
    renderButton(LOCAL, vi.fn(), LOCAL, { disabled: true })

    const button = await screen.findByRole('button', { name: 'Describe' })

    expect(button).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Why Describe is unavailable' })).toBeNull()
    expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull()
  })

  it('keeps the button disabled with the reason when its own state would also disable it', async () => {
    renderButton({ ...LOCAL, problem: 'Set the ANTHROPIC_API_KEY environment variable to your API key, then restart bussola' }, vi.fn(), LOCAL, { disabled: true })

    const button = await screen.findByRole('button', { name: 'Describe' })

    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription('Set the ANTHROPIC_API_KEY environment variable to your API key, then restart bussola')
  })

  it('names the provider the first time and runs only after Send code', async () => {
    const onRun = renderButton(LOCAL)

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))

    const notice = await screen.findByRole('dialog', { name: 'Send code to OpenAI-compatible endpoint?' })
    expect(notice).toHaveTextContent('This action sends the code it works on to OpenAI-compatible endpoint (model qwen2.5-coder) at http://localhost:11434/v1.')
    expect(onRun).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Send code' }))

    expect(onRun).toHaveBeenCalledWith(LOCAL.target)
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Describe' }))

    await waitFor(() => {
      expect(onRun).toHaveBeenCalledTimes(2)
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names the providers and models chosen for single AI actions in the notice', async () => {
    const unset = { provider: null, model: null, effort: null, endpoint: null, api_key_env: null, problem: null, uses: null }
    const operations = [
      { ...unset, key: 'impact' as const, title: 'Rate impact', model: 'qwen2.5-coder:1.5b', effort: 'low' as const, uses: { label: 'OpenAI-compatible endpoint', model: 'qwen2.5-coder:1.5b', endpoint: null } },
      { ...unset, key: 'review' as const, title: 'AI review', effort: 'high' as const },
      { ...unset, key: 'chat' as const, title: 'AI chat', provider: 'anthropic' as const, uses: { label: 'Anthropic API', model: 'claude-opus-5-5', endpoint: 'https://api.anthropic.com' } },
      { ...unset, key: 'describe' as const, title: 'Describe', provider: 'claude-code' as const, uses: { label: 'Claude Code CLI', model: null, endpoint: null } },
    ]
    renderButton({ ...LOCAL, operations })

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))

    const notice = await screen.findByRole('dialog', { name: 'Send code to OpenAI-compatible endpoint?' })
    expect(notice).toHaveTextContent('Rate impact uses OpenAI-compatible endpoint with the model qwen2.5-coder:1.5b.')
    expect(notice).toHaveTextContent('AI chat uses Anthropic API with the model claude-opus-5-5 at https://api.anthropic.com.')
    expect(notice).toHaveTextContent('Describe uses Claude Code CLI.')
    expect(notice).not.toHaveTextContent('AI review uses')
  })

  it('sends nothing when the notice is cancelled and asks again next time', async () => {
    const onRun = renderButton(LOCAL)

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))

    expect(onRun).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Describe' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  it('asks again when the provider, model or endpoint changes', async () => {
    window.localStorage.setItem('bussola.aiConsent', JSON.stringify(['openai-compatible|llama3|http://localhost:11434/v1']))
    const onRun = renderButton(LOCAL)

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))

    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(onRun).not.toHaveBeenCalled()
  })

  it('checks the provider again at click time, so an approval for an older endpoint does not apply', async () => {
    window.localStorage.setItem('bussola.aiConsent', JSON.stringify([LOCAL.target]))
    const moved = { ...LOCAL, endpoint: 'http://other.example/v1', target: 'openai-compatible|qwen2.5-coder|http://other.example/v1' }
    const onRun = renderButton(LOCAL, vi.fn(), moved)

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))

    expect(await screen.findByRole('dialog')).toHaveTextContent('at http://other.example/v1.')
    expect(onRun).not.toHaveBeenCalled()
  })

  it('does nothing when the status cannot be read again at click time', async () => {
    window.localStorage.setItem('bussola.aiConsent', JSON.stringify([LOCAL.target]))
    const onRun = renderButton(LOCAL, vi.fn(), null)

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not check the AI provider: Server error')
    expect(onRun).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('says why nothing happens when the provider broke after the page loaded', async () => {
    const broken = { ...LOCAL, problem: 'Set the ANTHROPIC_API_KEY environment variable' }
    const onRun = renderButton(LOCAL, vi.fn(), broken)

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Set the ANTHROPIC_API_KEY environment variable')
    expect(onRun).not.toHaveBeenCalled()
  })

  it('says why when AI was turned off after the page loaded', async () => {
    const onRun = renderButton(LOCAL, vi.fn(), { ...LOCAL, configured: false, provider: null, label: null, target: null, problem: null })

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('AI is turned off for this repository')
    expect(onRun).not.toHaveBeenCalled()
  })

  it('hands the reason to onNotice instead of showing it next to the button', async () => {
    const onNotice = vi.fn()
    renderButton(LOCAL, vi.fn(), { ...LOCAL, configured: false, provider: null, label: null, target: null, problem: null }, { onNotice })

    fireEvent.click(await screen.findByRole('button', { name: 'Describe' }))

    await waitFor(() => { expect(onNotice).toHaveBeenLastCalledWith('AI is turned off for this repository') })
    expect(onNotice).toHaveBeenCalledWith(null)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('runs once for a double click', async () => {
    window.localStorage.setItem('bussola.aiConsent', JSON.stringify([LOCAL.target]))
    const onRun = renderButton(LOCAL)

    const button = await screen.findByRole('button', { name: 'Describe' })
    fireEvent.click(button)
    fireEvent.click(button)

    await waitFor(() => {
      expect(onRun).toHaveBeenCalledTimes(1)
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(onRun).toHaveBeenCalledTimes(1)
  })

  it('names a text button by its text, without an aria-label, and keeps its title as is', async () => {
    renderButton(LOCAL, vi.fn(), LOCAL, { title: 'Ask the AI provider' })

    const button = await screen.findByRole('button', { name: 'Describe' })

    expect(button).toHaveTextContent('Describe')
    expect(button).not.toHaveAttribute('aria-label')
    expect(button).toHaveAttribute('title', 'Ask the AI provider')
  })

  it('shows an icon named by its label, in its tooltip too, and replaced by the spinner while checking', async () => {
    renderButton(LOCAL, vi.fn(), LOCAL, { title: 'Ask the AI provider', icon: <svg data-testid="icon" /> })

    const button = await screen.findByRole('button', { name: 'Describe' })

    expect(button).toHaveAttribute('title', 'Describe: Ask the AI provider')
    expect(button).toHaveAttribute('aria-label', 'Describe')
    expect(button).toHaveTextContent('')
    expect(screen.getByTestId('icon')).toBeInTheDocument()
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => undefined)))
    fireEvent.click(button)
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button.querySelector('.spinner')).not.toBeNull()
    expect(screen.queryByTestId('icon')).toBeNull()
  })
})
