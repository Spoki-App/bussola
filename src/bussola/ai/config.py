import json
import os
import tempfile
import tomllib
import urllib.parse
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from enum import StrEnum
from pathlib import Path

import platformdirs
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from bussola.ai.base import AiNotConfiguredError, describe_validation_error
from bussola.config import APP_NAME, UpdatesConfig

CONFIG_DIR_ENV = "BUSSOLA_CONFIG_DIR"
CONFIG_FILE = "config.toml"
DEFAULT_TIMEOUT_SECONDS = 600.0
MAX_TIMEOUT_SECONDS = 3600.0
HTTP_SCHEMES = ("http://", "https://")
MAX_PROMPT_CHARACTERS = 20_000
MULTILINE_LITERAL = "'''"
SPACE = 32


class ProviderName(StrEnum):
    NONE = "none"
    CLAUDE_CODE = "claude-code"
    ANTHROPIC = "anthropic"
    OPENAI_COMPATIBLE = "openai-compatible"


PROVIDER_LABELS = {
    ProviderName.CLAUDE_CODE: "Claude Code CLI",
    ProviderName.ANTHROPIC: "Anthropic API",
    ProviderName.OPENAI_COMPATIBLE: "OpenAI-compatible endpoint",
}
DEFAULT_MODELS = {ProviderName.ANTHROPIC: "claude-opus-5-5"}
DEFAULT_ENDPOINTS = {ProviderName.ANTHROPIC: "https://api.anthropic.com"}
DEFAULT_KEY_ENV = {ProviderName.ANTHROPIC: "ANTHROPIC_API_KEY"}
DEFAULT_CODE_LIMITS = {ProviderName.OPENAI_COMPATIBLE.value: 100_000}
MIN_CODE_CHARACTERS = 10


class Effort(StrEnum):
    LOW = "low"
    MEDIUM = "medium"
    HIGH = "high"


class AiOperation(StrEnum):
    DESCRIBE = "describe"
    IMPACT = "impact"
    REVIEW = "review"
    CHAT = "chat"


def http_endpoint(endpoint: str | None) -> str | None:
    if endpoint is None:
        return None
    if not endpoint.lower().startswith(HTTP_SCHEMES):
        raise ValueError("endpoint must start with http:// or https://")
    parts = urllib.parse.urlsplit(endpoint.rstrip("/"))
    if any(character.isspace() for character in endpoint) or parts.query or parts.fragment or parts.username is not None or not parts.hostname:
        raise ValueError("endpoint must be a plain http:// or https:// address with a host, without login, query or fragment")
    _ = parts.port
    return urllib.parse.urlunsplit(parts._replace(scheme=parts.scheme.lower(), netloc=parts.netloc.lower()))


class AiOperationConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    provider: ProviderName | None = None
    model: str | None = None
    effort: Effort | None = None
    endpoint: str | None = None
    api_key_env: str | None = None

    @field_validator("provider")
    @classmethod
    def _a_provider_or_global(cls, provider: ProviderName | None) -> ProviderName | None:
        if provider == ProviderName.NONE:
            raise ValueError("leave the provider out to use the one in [ai]")
        return provider

    @field_validator("model", "endpoint", "api_key_env", mode="before")
    @classmethod
    def _blank_is_global(cls, value: str | None) -> str | None:
        return value.strip() or None if isinstance(value, str) else value

    @field_validator("endpoint")
    @classmethod
    def _http_endpoint(cls, endpoint: str | None) -> str | None:
        return http_endpoint(endpoint)


class AiOperations(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    describe: AiOperationConfig = AiOperationConfig()
    impact: AiOperationConfig = AiOperationConfig()
    review: AiOperationConfig = AiOperationConfig()
    chat: AiOperationConfig = AiOperationConfig()

    def of(self, operation: AiOperation) -> AiOperationConfig:
        return getattr(self, operation.value)

    def custom(self) -> dict[str, dict[str, str]]:
        return {name: values for name, values in self.model_dump(mode="json", exclude_none=True).items() if values}


class AiPrompts(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    describe: str | None = Field(default=None, max_length=MAX_PROMPT_CHARACTERS)
    impact: str | None = Field(default=None, max_length=MAX_PROMPT_CHARACTERS)
    review: str | None = Field(default=None, max_length=MAX_PROMPT_CHARACTERS)
    chat: str | None = Field(default=None, max_length=MAX_PROMPT_CHARACTERS)

    @field_validator("describe", "impact", "review", "chat")
    @classmethod
    def _blank_is_default(cls, text: str | None) -> str | None:
        return text if text is None or text.strip() else None

    def custom(self) -> dict[str, str]:
        return {name: text for name, text in self.model_dump().items() if text is not None}


class UserAiConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    provider: ProviderName | None = None
    model: str | None = None
    endpoint: str | None = None
    timeout: float = Field(default=DEFAULT_TIMEOUT_SECONDS, gt=0, le=MAX_TIMEOUT_SECONDS)
    api_key_env: str | None = None
    max_tokens: int | None = Field(default=None, gt=0)
    max_code_characters: int | None = Field(default=None, ge=MIN_CODE_CHARACTERS)
    prompts: AiPrompts = AiPrompts()
    operations: AiOperations = AiOperations()

    def code_limit(self, provider: str) -> int | None:
        return self.max_code_characters or DEFAULT_CODE_LIMITS.get(provider)

    @field_validator("endpoint")
    @classmethod
    def _http_endpoint(cls, endpoint: str | None) -> str | None:
        return http_endpoint(endpoint)


class UserConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    ai: UserAiConfig = UserAiConfig()
    updates: UpdatesConfig = UpdatesConfig()


@dataclass(frozen=True)
class AiSettings:
    provider: ProviderName
    model: str | None = None
    endpoint: str | None = None
    timeout: float = DEFAULT_TIMEOUT_SECONDS
    api_key_env: str | None = None
    max_tokens: int | None = None
    effort: Effort | None = None
    operations: AiOperations = field(default_factory=AiOperations)
    section: str = "[ai]"

    @property
    def configured(self) -> bool:
        return self.provider != ProviderName.NONE

    @property
    def label(self) -> str | None:
        return PROVIDER_LABELS.get(self.provider)

    @property
    def target(self) -> str | None:
        if not self.configured:
            return None
        route = self.route()
        routes = {operation.value: own for operation in AiOperation if (own := self.for_operation(operation).route()) != route}
        return json.dumps([*route, routes] if routes else route)

    def route(self) -> list[str | None]:
        return [self.provider, self.model, self.endpoint]

    def for_operation(self, operation: AiOperation) -> "AiSettings":
        chosen = self.operations.of(operation)
        if chosen.provider is None or (chosen.provider == self.provider and chosen.endpoint is None and chosen.api_key_env is None):
            return replace(self, model=chosen.model or self.model, effort=chosen.effort)
        return replace(self.on_provider(chosen.provider, chosen), effort=chosen.effort, section=f"[ai.operations.{operation.value}]")

    def on_provider(self, provider: ProviderName, route: AiOperationConfig | None = None) -> "AiSettings":
        chosen = route or AiOperationConfig()
        own = UserAiConfig(
            provider=provider,
            model=chosen.model,
            endpoint=chosen.endpoint,
            api_key_env=chosen.api_key_env,
            timeout=self.timeout,
            max_tokens=self.max_tokens,
        )
        return replace(resolve_ai_settings(own), operations=self.operations)

    def api_key(self) -> str | None:
        return (os.environ.get(self.api_key_env) or None) if self.api_key_env else None


def default_config_file() -> Path:
    override = os.environ.get(CONFIG_DIR_ENV)
    return (Path(override) if override else Path(platformdirs.user_config_dir(APP_NAME))) / CONFIG_FILE


def load_user_config(path: Path | None) -> UserConfig:
    try:
        if path is None or not (path.exists() or path.is_symlink()):
            return UserConfig()
        return UserConfig.model_validate(tomllib.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError) as error:
        raise AiNotConfiguredError(f"Invalid configuration in {path}: {describe_config_error(error)}") from error


def save_user_ai_config(path: Path, ai: UserAiConfig) -> None:
    values = ai.model_dump(mode="json", exclude_none=True, exclude_defaults=True, exclude={"prompts", "operations"})
    lines = ["[ai]", *_toml_values(values)]
    for name, chosen in ai.operations.custom().items():
        lines += ["", f"[ai.operations.{name}]", *_toml_values(chosen)]
    prompts = ai.prompts.custom()
    if prompts:
        lines += ["", "[ai.prompts]", *(f"{name} = {_toml_text(text)}" for name, text in prompts.items())]
    updates = _saved_updates(path).model_dump(exclude_defaults=True)
    if updates:
        lines += ["", "[updates]", *_toml_values(updates)]
    text = "\n".join(lines) + "\n"
    if UserConfig.model_validate(tomllib.loads(text)).ai != ai:
        raise ValueError("these values cannot be written as TOML")
    target = path.resolve()
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=target.parent, prefix=f".{target.name}.", delete=False) as handle:
        handle.write(text)
    Path(handle.name).replace(target)


def _saved_updates(path: Path) -> UpdatesConfig:
    try:
        saved = tomllib.loads(path.read_text(encoding="utf-8")).get("updates", {})
    except (OSError, ValueError):
        return UpdatesConfig()
    try:
        return UpdatesConfig.model_validate(saved)
    except ValidationError as error:
        raise ValueError(f"Fix [updates] in {path} before saving: {describe_validation_error(error)}") from error


def _toml_values(values: Mapping[str, object]) -> list[str]:
    return [f"{name} = {json.dumps(value, ensure_ascii=False)}" for name, value in values.items()]


def _toml_text(text: str) -> str:
    if MULTILINE_LITERAL in text or any(ord(character) < SPACE and character not in "\t\n" for character in text) or "\r" in text:
        return json.dumps(text, ensure_ascii=False)
    return f"{MULTILINE_LITERAL}\n{text}{MULTILINE_LITERAL}"


def describe_config_error(error: Exception) -> str:
    return describe_validation_error(error) if isinstance(error, ValidationError) else str(error)


def resolve_ai_settings(user: UserAiConfig) -> AiSettings:
    provider = user.provider or ProviderName.NONE
    if provider == ProviderName.NONE:
        return AiSettings(ProviderName.NONE, operations=user.operations)
    if provider == ProviderName.CLAUDE_CODE:
        return AiSettings(provider, model=user.model, timeout=user.timeout, max_tokens=user.max_tokens, operations=user.operations)
    return AiSettings(
        provider=provider,
        model=user.model or DEFAULT_MODELS.get(provider),
        endpoint=user.endpoint or DEFAULT_ENDPOINTS.get(provider),
        timeout=user.timeout,
        api_key_env=user.api_key_env or DEFAULT_KEY_ENV.get(provider),
        max_tokens=user.max_tokens,
        operations=user.operations,
    )
