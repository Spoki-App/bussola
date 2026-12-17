import type { ReactNode } from 'react'

import { navigate } from '../navigation'
import { AddRepoForm } from './AddRepoForm'
import { AiSettingsPanel } from './AiSettingsPanel'
import { AutoSyncCheckbox } from './AutoSyncToggle'
import { CodeFontPanel } from './CodeFontPanel'
import { DiffLayoutPanel } from './DiffLayoutPanel'
import { DiffWrapCheckbox } from './DiffWrapToggle'
import { OpenPullRequestForm } from './OpenPullRequestForm'
import { ThemeColorsPanel } from './ThemeColorsPanel'
import { ThemePanel } from './ThemePanel'
import { UnitWidthPanel } from './UnitWidthPanel'

export const SETTING_CATEGORIES = ['Pull requests', 'Repositories', 'Appearance', 'Diff', 'AI'] as const

export type SettingCategory = (typeof SETTING_CATEGORIES)[number]

export interface Setting {
  category: SettingCategory
  name: string
  description: string
  render: (closeSettings: () => void) => ReactNode
}

export const SETTINGS: Setting[] = [
  {
    category: 'Pull requests',
    name: 'Open pull request',
    description: 'Paste a GitHub pull request link to start or continue its review.',
    render: (closeSettings) => <OpenPullRequestForm onOpened={closeSettings} />,
  },
  {
    category: 'Pull requests',
    name: 'Auto-sync',
    description:
      'On by default. While a pull request review is open, sync its comments with GitHub and bring in new commits by itself, without sending your comments or marking files as viewed. Turned off, nothing reaches GitHub until you press Sync. The Auto-sync switch next to Sync on a pull request changes it for that one only.',
    render: () => <AutoSyncCheckbox />,
  },
  {
    category: 'Repositories',
    name: 'Add repository',
    description: 'Add a local git repository, by path or by browsing your folders.',
    render: (closeSettings) => (
      <AddRepoForm
        onAdded={() => {
          closeSettings()
          navigate('/')
        }}
      />
    ),
  },
  {
    category: 'Appearance',
    name: 'Theme',
    description: 'System, Light, Dark, a theme installed in VS Code, Cursor and similar editors or an imported VS Code color theme, and export of the current colors as a VS Code theme.',
    render: () => <ThemePanel />,
  },
  {
    category: 'Appearance',
    name: 'Theme colors',
    description: 'Customize single colors of the theme with a color picker or hex value, check contrast and reset them.',
    render: () => <ThemeColorsPanel />,
  },
  {
    category: 'Appearance',
    name: 'Code font',
    description: 'The font, size, ligatures and font features used for code.',
    render: () => <CodeFontPanel />,
  },
  {
    category: 'Diff',
    name: 'Diff layout',
    description: 'Split, unified or automatic, and the window width from which automatic splits.',
    render: () => <DiffLayoutPanel />,
  },
  {
    category: 'Diff',
    name: 'Line wrap',
    description: 'Wrap long lines in the diff, or keep them on one row and scroll sideways.',
    render: () => <DiffWrapCheckbox />,
  },
  {
    category: 'Diff',
    name: 'Unit width',
    description: 'The width of the column of units: auto from the line length of the repository, 80, 100, 120 or 160 columns, or full width.',
    render: () => <UnitWidthPanel />,
  },
  {
    category: 'AI',
    name: 'AI provider and features',
    description:
      'General: the provider, model, endpoint and key variable used by the AI features, the code sent per call, and a connection test. Describe, Rate impact, AI review and AI chat: the provider, model, effort and prompt of each feature.',
    render: () => <AiSettingsPanel />,
  },
]
