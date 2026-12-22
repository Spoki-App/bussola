import { useState, type ReactNode } from 'react'

import { describeError } from '../api/client'
import { useMerge, useMergeOptions } from '../api/forge'
import type { CommitText, MergeMethod, MergeOptions, MergeResult } from '../api/types'
import { useModalDialog } from '../hooks/useModalDialog'
import { ErrorNote } from './Badges'
import { Segmented } from './Segmented'

const METHOD_LABELS: Record<MergeMethod, string> = {
  merge: 'Create a merge commit',
  squash: 'Squash and merge',
  rebase: 'Rebase and merge',
}

interface Props {
  reviewId: number
  onMerged: (result: MergeResult) => void
  onClose: () => void
}

export function MergeDialog({ reviewId, onMerged, onClose }: Props) {
  const { ref, close } = useModalDialog()
  const options = useMergeOptions(reviewId)
  const merge = useMerge(reviewId)

  return (
    <dialog
      ref={ref}
      className="picker merge-dialog"
      aria-labelledby="merge-dialog-title"
      onClose={onClose}
      onCancel={(event) => {
        if (merge.isPending) {
          event.preventDefault()
        }
      }}
    >
      <header className="picker-header">
        <h2 id="merge-dialog-title">Merge pull request</h2>
      </header>
      {options.error && <ErrorNote message={describeError(options.error)} />}
      {options.data ? (
        <MergeForm options={options.data} merge={merge} onMerged={onMerged} close={close} />
      ) : (
        <>
          {!options.error && <p className="muted">Checking whether the pull request can be merged...</p>}
          <Actions close={close} />
        </>
      )}
    </dialog>
  )
}

function Actions({ close, busy = false, children }: { close: () => void; busy?: boolean; children?: ReactNode }) {
  return (
    <div className="composer-actions">
      <button type="button" disabled={busy} onClick={close}>
        Cancel
      </button>
      {children}
    </div>
  )
}

interface FormProps {
  options: MergeOptions
  merge: ReturnType<typeof useMerge>
  onMerged: (result: MergeResult) => void
  close: () => void
}

function MergeForm({ options, merge, onMerged, close }: FormProps) {
  const [choice, setChoice] = useState<MergeMethod | null>(null)
  const [edits, setEdits] = useState<Partial<Record<MergeMethod, CommitText>>>({})
  const [deleteBranch, setDeleteBranch] = useState(false)
  const method = choice !== null && options.methods.includes(choice) ? choice : options.default_method
  if (method === null) {
    return (
      <>
        <ErrorNote message="This repository allows no merge method. Enable one in its settings on GitHub." />
        <Actions close={close} />
      </>
    )
  }
  const text = edits[method] ?? options.commit_texts[method]
  const blocked = options.blockers.length > 0
  const disabled = blocked || merge.isPending || text?.title.trim() === ''
  const edit = (change: Partial<CommitText>) => {
    if (text) {
      setEdits({ ...edits, [method]: { ...text, ...change } })
    }
  }
  const submit = () => {
    if (disabled) {
      return
    }
    const request = { method, head_sha: options.head_sha, title: text?.title ?? '', message: text?.message ?? '', delete_branch: deleteBranch }
    merge.mutateAsync(request).then(
      (result) => {
        onMerged(result)
        close()
      },
      () => undefined,
    )
  }

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      {options.stacked && <p className="notice">This pull request is part of a stack: merging it also merges the open pull requests below it in the stack.</p>}
      {blocked && (
        <div className="notice warning">
          <p>Merging is blocked:</p>
          <ul>
            {options.blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        </div>
      )}
      <Segmented
        label="Merge method"
        labels={Object.fromEntries(options.methods.map((item) => [item, METHOD_LABELS[item]])) as Record<MergeMethod, string>}
        value={method}
        onChange={setChoice}
      />
      {text && (
        <>
          <label>
            Commit title
            <input value={text.title} onChange={(event) => { edit({ title: event.target.value }) }} />
          </label>
          <label>
            Commit message
            <textarea rows={6} value={text.message} onChange={(event) => { edit({ message: event.target.value }) }} />
          </label>
        </>
      )}
      {options.branch_deletion === 'optional' && (
        <label className="checkbox">
          <input type="checkbox" checked={deleteBranch} onChange={(event) => { setDeleteBranch(event.target.checked) }} />
          Delete the branch after merging
        </label>
      )}
      {options.branch_deletion === 'automatic' && <p className="muted">GitHub deletes the branch after merging, as set in the repository settings.</p>}
      {merge.error && <ErrorNote message={describeError(merge.error)} />}
      <Actions close={close} busy={merge.isPending}>
        <button type="submit" className="primary" disabled={disabled}>
          {merge.isPending ? 'Merging...' : 'Merge'}
        </button>
      </Actions>
    </form>
  )
}
