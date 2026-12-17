import { queryOptions, useMutation, useQuery, useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query'

import { deleteJson, getJson, postJson } from './client'
import type {
  ApprovalRequest,
  BulkApprovalRequest,
  BulkApprovalResult,
  BulkRevocationResult,
  DirectoryListing,
  EditorTheme,
  RepositoryScan,
  DiffMode,
  Refs,
  ReleaseNotes,
  Repo,
  Review,
  ReviewDetail,
  Reviewer,
  Unit,
  UnitDiff,
  UnitFilter,
  UpdateJob,
  UpdateStatus,
} from './types'

const REVIEW_POLL_MS = 5000

export const keys = {
  repos: ['repos'] as const,
  refs: (repoId: number) => ['refs', repoId] as const,
  allReviews: ['reviews'] as const,
  reviews: (repoId: number) => ['reviews', repoId] as const,
  review: (reviewId: number) => ['review', reviewId] as const,
  units: (reviewId: number) => ['units', reviewId] as const,
  diffs: (reviewId: number) => ['diff', reviewId] as const,
}

export function invalidate(client: QueryClient, queryKeys: readonly QueryKey[]) {
  return Promise.all(queryKeys.map((queryKey) => client.invalidateQueries({ queryKey })))
}

export function useInvalidatingMutation<TArgs, TResult>(queryKeys: readonly QueryKey[], mutationFn: (args: TArgs) => Promise<TResult>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn,
    onMutate: () => Promise.all(queryKeys.map((queryKey) => client.cancelQueries({ queryKey }))),
    onSuccess: () => invalidate(client, queryKeys),
  })
}

function diffVersion(unit: Unit): string {
  return [unit.state, unit.approval_id ?? '', String(unit.rows_approved), String(unit.base_changed)].join(':')
}

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => getJson<Reviewer>('/me') })
}

const UPDATE_POLL_MS = 60 * 60 * 1000
export const UPDATE_PROGRESS_POLL_MS = 1000
const updateKey = ['updates'] as const

export function useUpdateStatus() {
  return useQuery({
    queryKey: updateKey,
    queryFn: () => getJson<UpdateStatus>('/updates'),
    staleTime: UPDATE_POLL_MS,
    refetchInterval: (query) => (query.state.data?.job.state === 'running' ? UPDATE_PROGRESS_POLL_MS : UPDATE_POLL_MS),
    retry: false,
  })
}

export function useReleaseNotes(version: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['update-notes', version],
    queryFn: () => getJson<ReleaseNotes[]>('/updates/notes'),
    enabled: enabled && version !== null,
    staleTime: Infinity,
    retry: false,
  })
}

export function useInstallUpdate() {
  return useInvalidatingMutation([updateKey], () => postJson<UpdateJob>('/updates/install'))
}

export function useRestartBussola() {
  return useMutation({ mutationFn: (force: boolean) => postJson<{ restarting: boolean }>('/updates/restart', { force }) })
}

export function useRepos() {
  return useQuery({ queryKey: keys.repos, queryFn: () => getJson<Repo[]>('/repos') })
}

export function useAddRepo() {
  return useInvalidatingMutation([keys.repos, ['repository-scan']], (path: string) => postJson<Repo>('/repos', { path }))
}

export function useDirectories(path: string | undefined) {
  return useQuery({
    queryKey: ['directories', path ?? ''],
    queryFn: () => getJson<DirectoryListing>(path === undefined ? '/directories' : `/directories?path=${encodeURIComponent(path)}`),
    placeholderData: (previous) => previous,
    retry: false,
  })
}

const SCAN_STALE_MS = 5 * 60 * 1000

export function useEditorThemes() {
  return useQuery({
    queryKey: ['editor-themes'],
    queryFn: () => getJson<EditorTheme[]>('/editor-themes'),
    staleTime: SCAN_STALE_MS,
    retry: false,
  })
}

export function useRepositoryScan() {
  return useQuery({
    queryKey: ['repository-scan'],
    queryFn: () => getJson<RepositoryScan>('/directories/repositories'),
    staleTime: SCAN_STALE_MS,
    retry: false,
  })
}

export function useRefs(repoId: number) {
  return useQuery({ queryKey: keys.refs(repoId), queryFn: () => getJson<Refs>(`/repos/${String(repoId)}/refs`) })
}

export function useReviews(repoId: number) {
  return useQuery({ queryKey: keys.reviews(repoId), queryFn: () => getJson<Review[]>(`/repos/${String(repoId)}/reviews`) })
}

export function useCreateReview(repoId: number) {
  return useInvalidatingMutation([keys.reviews(repoId)], (body: { head_ref: string; base_ref: string }) => postJson<ReviewDetail>(`/repos/${String(repoId)}/reviews`, body))
}

export function useReview(reviewId: number) {
  return useQuery({
    queryKey: keys.review(reviewId),
    queryFn: ({ signal }) => getJson<ReviewDetail>(`/reviews/${String(reviewId)}`, signal),
    refetchInterval: REVIEW_POLL_MS,
  })
}

export function unitsQuery(reviewId: number, revisionId: number | undefined, filter: UnitFilter) {
  return queryOptions({
    queryKey: [...keys.units(reviewId), revisionId, filter],
    queryFn: ({ signal }) => getJson<Unit[]>(`/reviews/${String(reviewId)}/units?revision_id=${String(revisionId)}&filter=${filter}`, signal),
  })
}

export function useUnits(reviewId: number, revisionId: number | undefined, filter: UnitFilter) {
  return useQuery({ ...unitsQuery(reviewId, revisionId, filter), enabled: revisionId !== undefined, placeholderData: (previous) => previous })
}

export function useUnitDiff(reviewId: number, unit: Unit, mode: DiffMode | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...keys.diffs(reviewId), unit.id, mode, diffVersion(unit)],
    queryFn: ({ signal }) => getJson<UnitDiff>(`/reviews/${String(reviewId)}/units/${String(unit.id)}/diff${mode ? `?mode=${mode}` : ''}`, signal),
    enabled,
  })
}

function useReviewMutation<TArgs, TResult>(reviewId: number, mutationFn: (args: TArgs) => Promise<TResult>) {
  return useInvalidatingMutation([keys.units(reviewId), keys.review(reviewId)], mutationFn)
}

export function useApprove(reviewId: number) {
  return useReviewMutation(reviewId, (body: ApprovalRequest) => postJson<unknown>(`/reviews/${String(reviewId)}/approvals`, body))
}

export function useRevoke(reviewId: number) {
  return useReviewMutation(reviewId, (approvalId: string) => deleteJson<unknown>(`/reviews/${String(reviewId)}/approvals/${approvalId}`))
}

export function useRevokeSelections(reviewId: number) {
  return useReviewMutation(reviewId, (selectionIds: string[]) =>
    Promise.all(selectionIds.map((id) => deleteJson<unknown>(`/reviews/${String(reviewId)}/row-approvals/${id}`))),
  )
}

export function useBulkApprove(reviewId: number) {
  return useReviewMutation(reviewId, (body: BulkApprovalRequest) => postJson<BulkApprovalResult>(`/reviews/${String(reviewId)}/approvals/bulk`, body))
}

export function useBulkRevoke(reviewId: number) {
  return useReviewMutation(reviewId, (body: BulkApprovalRequest) => postJson<BulkRevocationResult>(`/reviews/${String(reviewId)}/approvals/bulk-revoke`, body))
}

export function useFinishReview(reviewId: number) {
  return useReviewMutation(reviewId, () => postJson<unknown>(`/reviews/${String(reviewId)}/sessions`))
}
