import threading
from pathlib import Path

from bussola.storage.database import Database
from bussola.storage.models import Repo, Review
from bussola.storage.repositories import Store

LOCK_WAIT_SECONDS = 0.2


def test_concurrent_requests_share_the_first_review(tmp_path: Path) -> None:
    database = Database.open(tmp_path)
    with database.session() as session:
        store = Store(session)
        repo_id = store.reviews.add_repo(Repo(path="/work/shop", root_commit="a1b2c3")).id
        store.commit()
    found: list[Review] = []

    with database.session() as first, database.session() as second:
        created = Store(first).reviews.find_or_add_review(repo_id, "refs/heads/feature", "origin/main")
        other = threading.Thread(target=lambda: found.append(Store(second).reviews.find_or_add_review(repo_id, "refs/heads/feature", "origin/main")))
        other.start()
        other.join(LOCK_WAIT_SECONDS)
        Store(first).commit()
        other.join()

    assert [review.id for review in found] == [created.id]


def test_finds_the_review_already_there(tmp_path: Path) -> None:
    database = Database.open(tmp_path)
    with database.session() as session:
        store = Store(session)
        repo_id = store.reviews.add_repo(Repo(path="/work/shop", root_commit="a1b2c3")).id
        first = store.reviews.find_or_add_review(repo_id, "refs/heads/feature", "origin/main")
        again = store.reviews.find_or_add_review(repo_id, "refs/heads/feature", "origin/main")
        other_base = store.reviews.find_or_add_review(repo_id, "refs/heads/feature", "origin/develop")

    assert again.id == first.id
    assert other_base.id != first.id
