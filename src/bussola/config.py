import os
import tomllib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import platformdirs
from pydantic import BaseModel, ConfigDict

APP_NAME = "bussola"
DATA_DIR_ENV = "BUSSOLA_DATA_DIR"
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8765
STATIC_DIR = Path(__file__).parent / "static"
REPO_CONFIG_FILE = ".bussola.toml"
DEFAULT_BASE_CANDIDATES = ("develop", "main", "master")
DEFAULT_FILE_LEVEL = ("**/migrations/*.py", "*.lock", "package-lock.json", "pnpm-lock.yaml", "*.min.js")


class RepoConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    base_branch: str | None = None
    file_level: tuple[str, ...] = DEFAULT_FILE_LEVEL
    ignore: tuple[str, ...] = ()
    review_rules: bool = True
    ai: Any = None


def load_repo_config(root: Path) -> RepoConfig:
    path = root / REPO_CONFIG_FILE
    if not path.is_file():
        return RepoConfig()
    return RepoConfig.model_validate(tomllib.loads(path.read_text(encoding="utf-8")))


class UpdatesConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    check: bool = True


@dataclass(frozen=True)
class AppSettings:
    data_dir: Path
    static_dir: Path = STATIC_DIR
    identity_dir: Path | None = None
    token: str | None = None
    allowed_hosts: frozenset[str] = field(default_factory=frozenset)
    config_file: Path | None = None
    port: int | None = None
    update_check: bool = False


def default_data_dir() -> Path:
    override = os.environ.get(DATA_DIR_ENV)
    return Path(override) if override else Path(platformdirs.user_data_dir(APP_NAME))
