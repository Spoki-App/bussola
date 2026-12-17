from collections.abc import Collection
from dataclasses import dataclass

from bussola.errors import ForbiddenError, InvalidRequestError, NotFoundError
from bussola.review.context import ReviewContext
from bussola.review.keys import KeyTuple, key_of
from bussola.review.overview import approval_set
from bussola.review.rows import ROW_APPROVABLE_KINDS, Side, side_lines
from bussola.review.states import DONE_STATES, UnitState, UnitStatus, compute_statuses, snapshot_rows
from bussola.storage.models import Approval, Revision, RowApproval, UnitSnapshot, new_id, utcnow
from bussola.units.model import UnitKind

APPROVED_TEXT_LIMIT_BYTES = 1_000_000
REVOCABLE_STATES = frozenset({UnitState.APPROVED, UnitState.PARTIAL})

type LineRange = tuple[int, int]


@dataclass(frozen=True)
class BulkApproval:
    approvals: list[Approval]
    approved_unit_ids: list[int]
    skipped_unit_ids: list[int]


@dataclass(frozen=True)
class BulkRevocation:
    approvals: list[Approval]
    row_approvals: list[RowApproval]
    revoked_unit_ids: list[int]
    skipped_unit_ids: list[int]


def approve_unit(context: ReviewContext, snapshot: UnitSnapshot) -> Approval:
    return context.store.approvals.add_approvals([_approval_for(context, snapshot)])[0]


def approve_file(context: ReviewContext, revision: Revision, path: str) -> list[Approval]:
    snapshots = context.store.reviews.snapshots(revision.id, texts=False)
    in_file = [snapshot for snapshot in snapshots if snapshot.path == path]
    if not in_file:
        raise NotFoundError(f"No changed units in {path}")
    statuses = compute_statuses(snapshots, approval_set(context))
    pending = [snapshot for snapshot in in_file if statuses[snapshot.id].state not in DONE_STATES]
    return context.store.approvals.add_approvals([_approval_for(context, snapshot) for snapshot in pending])


def approve_rows(context: ReviewContext, snapshot: UnitSnapshot, head_range: LineRange | None, base_range: LineRange | None) -> list[RowApproval]:
    if UnitKind(snapshot.kind) not in ROW_APPROVABLE_KINDS:
        raise InvalidRequestError("Only module and file units can be approved by selection")
    file_lines = {side: [line.file_line for line in side_lines(snapshot, side)] for side in Side}
    ranges = {Side.HEAD: head_range, Side.BASE: base_range}
    already = approval_set(context).approved_rows_by_key().get(key_of(snapshot), set())
    selected = [row for row in snapshot_rows(snapshot) if _in_range(file_lines[row.side][row.index], ranges[row.side]) and row.row_hash not in already]
    if not selected:
        raise InvalidRequestError("The selection contains no changed lines that still need approval")
    selection_id = new_id()
    revision_id = snapshot.revision_id
    rows = [
        RowApproval(
            review_id=context.review.id,
            reviewer_id=context.reviewer.id,
            path=snapshot.path,
            kind=snapshot.kind,
            qualified_name=snapshot.qualified_name,
            side=row.side.value,
            row_hash=row.row_hash,
            line_text=row.text,
            selection_id=selection_id,
            revision_id=revision_id,
        )
        for row in selected
    ]
    return context.store.approvals.add_row_approvals(rows)


def approve_units(context: ReviewContext, revision: Revision, unit_ids: Collection[int], paths: Collection[str]) -> BulkApproval:
    snapshots = context.store.reviews.snapshots(revision.id, texts=False)
    targets = _bulk_targets(snapshots, unit_ids, paths)
    statuses = compute_statuses(snapshots, approval_set(context))
    pending = [snapshot for snapshot in targets if statuses[snapshot.id].state not in DONE_STATES]
    approvals = context.store.approvals.add_approvals([_approval_for(context, snapshot) for snapshot in pending])
    pending_ids = {snapshot.id for snapshot in pending}
    return BulkApproval(approvals, [snapshot.id for snapshot in pending], [snapshot.id for snapshot in targets if snapshot.id not in pending_ids])


def revoke_units(context: ReviewContext, revision: Revision, unit_ids: Collection[int], paths: Collection[str]) -> BulkRevocation:
    snapshots = context.store.reviews.snapshots(revision.id, texts=False)
    targets = _bulk_targets(snapshots, unit_ids, paths)
    own = approval_set(context)
    statuses = compute_statuses(snapshots, own)
    rows_by_key = _active_rows_by_key(own.row_approvals)
    revoked_at = utcnow()
    approvals: dict[str, Approval] = {}
    rows: dict[str, RowApproval] = {}
    revoked_ids: list[int] = []
    for snapshot in targets:
        status = statuses[snapshot.id]
        if status.state not in REVOCABLE_STATES:
            continue
        approval = _counted_approval(status)
        unit_rows = rows_by_key.get(key_of(snapshot), [])
        if approval is None and not unit_rows:
            continue
        if approval is not None:
            approvals[approval.id] = approval
        rows.update((row.id, row) for row in unit_rows)
        revoked_ids.append(snapshot.id)
    for revoked in (*approvals.values(), *rows.values()):
        revoked.revoked_at = revoked_at
    revoked_set = set(revoked_ids)
    return BulkRevocation(list(approvals.values()), list(rows.values()), revoked_ids, [snapshot.id for snapshot in targets if snapshot.id not in revoked_set])


def revoke_approval(context: ReviewContext, approval_id: str) -> Approval:
    approval = context.store.approvals.get_approval(approval_id)
    if approval is None or approval.review_id != context.review.id:
        raise NotFoundError("Approval not found")
    if approval.reviewer_id != context.reviewer.id:
        raise ForbiddenError("You can only revoke your own approvals")
    if approval.revoked_at is None:
        approval.revoked_at = utcnow()
    return approval


def revoke_selection(context: ReviewContext, selection_id: str) -> list[RowApproval]:
    rows = [row for row in context.store.approvals.selection(selection_id) if row.review_id == context.review.id]
    if not rows:
        raise NotFoundError("Selection not found")
    if any(row.reviewer_id != context.reviewer.id for row in rows):
        raise ForbiddenError("You can only revoke your own approvals")
    revoked_at = utcnow()
    for row in rows:
        if row.revoked_at is None:
            row.revoked_at = revoked_at
    return rows


def _approval_for(context: ReviewContext, snapshot: UnitSnapshot) -> Approval:
    text = snapshot.head_text
    if text is not None and len(text.encode()) > APPROVED_TEXT_LIMIT_BYTES:
        text = None
    return Approval(
        review_id=context.review.id,
        reviewer_id=context.reviewer.id,
        path=snapshot.path,
        kind=snapshot.kind,
        qualified_name=snapshot.qualified_name,
        head_hash=snapshot.head_hash,
        base_hash=snapshot.base_hash,
        approved_text=text,
        revision_id=snapshot.revision_id,
    )


def _bulk_targets(snapshots: list[UnitSnapshot], unit_ids: Collection[int], paths: Collection[str]) -> list[UnitSnapshot]:
    known_ids = {snapshot.id for snapshot in snapshots}
    missing_ids = sorted(set(unit_ids) - known_ids)
    if missing_ids:
        raise NotFoundError(f"Units not found in this revision: {', '.join(str(unit_id) for unit_id in missing_ids)}")
    missing_paths = sorted(set(paths) - {snapshot.path for snapshot in snapshots})
    if missing_paths:
        raise NotFoundError(f"No changed units in {', '.join(missing_paths)}")
    wanted_ids, wanted_paths = set(unit_ids), set(paths)
    return [snapshot for snapshot in snapshots if snapshot.id in wanted_ids or snapshot.path in wanted_paths]


def _counted_approval(status: UnitStatus) -> Approval | None:
    if status.state != UnitState.APPROVED or status.approved_row_hashes:
        return None
    return status.approval


def _active_rows_by_key(row_approvals: Collection[RowApproval]) -> dict[KeyTuple, list[RowApproval]]:
    rows: dict[KeyTuple, list[RowApproval]] = {}
    for row in row_approvals:
        if row.revoked_at is None:
            rows.setdefault(key_of(row), []).append(row)
    return rows


def _in_range(file_line: int | None, line_range: LineRange | None) -> bool:
    return file_line is not None and line_range is not None and line_range[0] <= file_line <= line_range[1]
