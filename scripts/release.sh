#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

VERSION="${1:-}"
echo "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' || { echo "usage: scripts/release.sh X.Y.Z"; exit 1; }
[ "$(git rev-parse --abbrev-ref HEAD)" = "main" ] || { echo "release from main only"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "working tree not clean"; exit 1; }
git fetch -q --tags
if git rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null; then echo "tag v$VERSION exists"; exit 1; fi

python3 scripts/changelog.py release "$VERSION" --date "$(date -u +%Y-%m-%d)"
uv version --no-sync "$VERSION" >/dev/null

git add -A -- pyproject.toml uv.lock CHANGELOG.md changelog.d
git commit -q -m "chore(release): v$VERSION"
git tag -a "v$VERSION" -m "v$VERSION"
git push -q origin main "v$VERSION"
echo "pushed v$VERSION: the Release workflow publishes it to PyPI and GitHub"
