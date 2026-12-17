from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0018"
down_revision: str | None = "0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    with op.batch_alter_table("forge_links", schema=None) as batch_op:
        batch_op.add_column(sa.Column("conversation_cursor", sa.Text(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("forge_links", schema=None) as batch_op:
        batch_op.drop_column("conversation_cursor")
