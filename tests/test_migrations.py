from pathlib import Path

from alembic import command
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from sqlalchemy import text

from bussola.storage.database import Database, alembic_config
from bussola.storage.models import Base


def test_migrations_produce_the_model_schema(tmp_path: Path) -> None:
    database = Database.open(tmp_path)

    with database.engine.connect() as connection:
        differences = compare_metadata(MigrationContext.configure(connection), Base.metadata)

    assert differences == []


def test_upgrading_keeps_reviewers_that_other_rows_point_at(tmp_path: Path) -> None:
    database = Database(f"sqlite:///{tmp_path / 'bussola.db'}")
    config = alembic_config(database.url)
    with database.engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0011")
        connection.execute(text("INSERT INTO repos (path, root_commit, created_at) VALUES ('/repo', 'abc', '2026-01-01')"))
        connection.execute(text("INSERT INTO reviewers (email, name) VALUES ('a@b.c', 'Alice')"))
        connection.execute(text("INSERT INTO reviews (repo_id, head_ref, base_ref, created_at) VALUES (1, 'feature', 'main', '2026-01-01')"))
        connection.execute(
            text("INSERT INTO revisions (review_id, number, head_sha, base_sha, merge_base_sha, created_at) VALUES (1, 1, 'h', 'b', 'm', '2026-01-01')")
        )
        connection.execute(text("INSERT INTO review_sessions (review_id, reviewer_id, revision_id, id, completed_at) VALUES (1, 1, 1, 's', '2026-01-01')"))

    database.migrate()

    with database.engine.connect() as connection:
        assert connection.execute(text("SELECT name, ai FROM reviewers")).all() == [("Alice", 0)]


def test_upgrading_and_downgrading_keeps_threads_that_have_comments(tmp_path: Path) -> None:
    database = Database(f"sqlite:///{tmp_path / 'bussola.db'}")
    config = alembic_config(database.url)
    with database.engine.begin() as connection:
        config.attributes["connection"] = connection
        command.upgrade(config, "0011")
        connection.execute(text("INSERT INTO repos (path, root_commit, created_at) VALUES ('/repo', 'abc', '2026-01-01')"))
        connection.execute(text("INSERT INTO reviewers (email, name) VALUES ('a@b.c', 'Alice')"))
        connection.execute(text("INSERT INTO reviews (repo_id, head_ref, base_ref, created_at) VALUES (1, 'feature', 'main', '2026-01-01')"))
        connection.execute(
            text("INSERT INTO revisions (review_id, number, head_sha, base_sha, merge_base_sha, created_at) VALUES (1, 1, 'h', 'b', 'm', '2026-01-01')")
        )
        connection.execute(
            text("""
                INSERT INTO threads (id, review_id, scope, created_by, created_revision_id, context_before, context_after, status, created_at)
                VALUES ('t', 1, 'review', 1, 1, '[]', '[]', 'open', '2026-01-01')
            """)
        )
        connection.execute(text("INSERT INTO comments (id, thread_id, author_id, body, created_at) VALUES ('c', 't', 1, 'Why?', '2026-01-01')"))

    database.migrate()

    with database.engine.begin() as connection:
        assert connection.execute(text("SELECT id, outdated_on_forge FROM threads")).all() == [("t", 0)]
        config.attributes["connection"] = connection
        command.downgrade(config, "0019")
        assert connection.execute(text("SELECT id, body FROM comments")).all() == [("c", "Why?")]
