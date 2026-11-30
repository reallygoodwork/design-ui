#!/usr/bin/env bash
# Publishes @reallygoodwork/design-ui-core, -react and -mcp to npm.
# Refuses to run unless everything that could publish the wrong thing checks
# out, shows exactly what each package will contain, and asks before publishing.
#
#   bun run publish:packages            # checks, then asks before publishing
#   bun run publish:packages --dry-run  # checks and packs, publishes nothing
set -euo pipefail
cd "$(dirname "$0")/.."

PACKAGES=(core react mcp) # core first: react and mcp depend on it
DRY_RUN=false
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=true

fail() { printf '✗ %b\n' "$*" >&2; exit 1; }
ok() { echo "✓ $*"; }

# 1. Publish only committed code from main, in step with GitHub.
[[ -z "$(git status --porcelain)" ]] || fail "Uncommitted changes. Commit or stash them first."
branch="$(git rev-parse --abbrev-ref HEAD)"
[[ "$branch" == "main" ]] || $DRY_RUN || fail "On '$branch'. Publish from main."
git fetch --quiet origin main
[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || $DRY_RUN \
	|| fail "main isn't the same as origin/main. Pull or push first."
ok "clean tree on $branch"

# 2. Signed in to npm, to the public registry.
registry="$(npm config get registry)"
[[ "$registry" == "https://registry.npmjs.org/" ]] || fail "npm registry is $registry, expected https://registry.npmjs.org/"
user="$(npm whoami 2>/dev/null)" || fail "Not signed in to npm. Run: npm login"
ok "signed in to npm as $user"

# 3. One version for all three, not yet published, and react/mcp ask for that core.
version="$(node -p "require('./packages/core/package.json').version")"
for p in "${PACKAGES[@]}"; do
	manifest="packages/$p/package.json"
	name="$(node -p "require('./$manifest').name")"
	v="$(node -p "require('./$manifest').version")"
	[[ "$v" == "$version" ]] || fail "$name is $v, core is $version. Use one version for all three."
	[[ "$(node -p "require('./$manifest').private ?? false")" == "false" ]] || fail "$name is marked private."
	[[ "$(node -p "require('./$manifest').publishConfig?.access")" == "public" ]] || fail "$name has no publishConfig.access: public."
	if [[ "$p" != core ]]; then
		want="$(node -p "require('./$manifest').dependencies['@reallygoodwork/design-ui-core']")"
		[[ "$want" == "$version" ]] || fail "$name depends on core $want, not $version."
	fi
	if npm view "$name@$version" version >/dev/null 2>&1; then
		fail "$name@$version is already on npm. Bump the version."
	fi
done
ok "version $version, not yet published"

# 4. The code passes, and the packed tarballs work in a fresh app.
bun run lint
bun run test
bun run smoke
ok "lint, tests and smoke test pass"

# 5. Nothing in the tarballs but what we mean to ship.
for p in "${PACKAGES[@]}"; do
	tarball=".packs/$(ls .packs | grep -- "-$p-$version.tgz")"
	unexpected="$(tar tzf "$tarball" | grep -vE '^package/(dist/.+\.(js|d\.ts)|schema/[^/]+\.json|styles\.css|package\.json|README\.md|LICENSE)$' || true)"
	[[ -z "$unexpected" ]] || fail "$tarball has files it shouldn't:\n$unexpected"
	if tar xzOf "$tarball" | grep -qE 'sk-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|PRIVATE KEY-----|/Users/[a-z]'; then
		fail "$tarball contains something that looks like a secret or a local path."
	fi
	echo
	echo "── $tarball"
	tar tzf "$tarball" | sed 's#^package/#  #' | grep -vE '^  dist/.+' || true
	echo "  dist/: $(tar tzf "$tarball" | grep -c '^package/dist/') files, $(du -h "$tarball" | cut -f1) packed"
done
echo
ok "tarballs contain only build output, schema, styles, README, LICENSE"

if $DRY_RUN; then
	echo "Dry run: nothing published."
	exit 0
fi

# 6. Ask, then publish the exact tarballs that were checked.
read -r -p "Publish version $version of core, react and mcp to npm as $user? Type the version to confirm: " answer
[[ "$answer" == "$version" ]] || fail "Not published."
for p in "${PACKAGES[@]}"; do
	npm publish ".packs/$(ls .packs | grep -- "-$p-$version.tgz")" --access public
done
git tag "v$version"
ok "published $version. Push the tag with: git push origin v$version"
