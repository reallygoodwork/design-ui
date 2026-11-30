#!/usr/bin/env bash
# Checks and publishes @reallygoodwork/design-ui-core, -react and -mcp.
#
# Publishing normally happens in GitHub Actions (.github/workflows/release.yml):
# merge a PR that bumps the version and the workflow stages it on npm for a
# maintainer to approve. The workflow runs this with --dry-run to check and
# pack, then stages the packed tarballs in a separate job.
#
#   bun run publish:packages --dry-run  # all checks, publishes nothing
#   bun run publish:packages            # local fallback: checks, asks, publishes
#
# Only versions not yet on npm are published, so a release that stopped part
# way can be run again. If all three are already published, there's nothing to do.
set -euo pipefail
cd "$(dirname "$0")/.."

PACKAGES=(core react mcp) # core first: react and mcp depend on it
MODE=local
case "${1:-}" in
	--dry-run) MODE=dry-run ;;
	"") ;;
	*) echo "Unknown option: $1" >&2; exit 2 ;;
esac

fail() { printf '✗ %b\n' "$*" >&2; exit 1; }
ok() { echo "✓ $*"; }
summary() { [[ -n "${GITHUB_STEP_SUMMARY:-}" ]] && printf '%b\n' "$*" >>"$GITHUB_STEP_SUMMARY"; return 0; }
output() { [[ -n "${GITHUB_OUTPUT:-}" ]] && echo "$1=$2" >>"$GITHUB_OUTPUT"; return 0; }

# 1. Publish only committed code from main.
[[ -z "$(git status --porcelain)" ]] || fail "Uncommitted changes. Commit or stash them first."
if [[ "$MODE" == local ]]; then
	branch="$(git rev-parse --abbrev-ref HEAD)"
	[[ "$branch" == main ]] || fail "On '$branch'. Publish from main."
	git fetch --quiet origin main
	[[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || fail "main isn't the same as origin/main. Pull or push first."
fi
ok "clean tree"

# 2. The public registry, and locally a signed-in user. (In Actions, npm signs
#    in with the workflow's OIDC identity: trusted publishing, no token.)
registry="$(npm config get registry)"
[[ "$registry" == "https://registry.npmjs.org/" ]] || fail "npm registry is $registry, expected https://registry.npmjs.org/"
if [[ "$MODE" == local ]]; then
	user="$(npm whoami 2>/dev/null)" || fail "Not signed in to npm. Run: npm login"
	ok "signed in to npm as $user"
fi

# 3. One version for all three, and react/mcp ask for exactly that core.
version="$(node -p "require('./packages/core/package.json').version")"
to_publish=()
for p in "${PACKAGES[@]}"; do
	manifest="packages/$p/package.json"
	name="$(node -p "require('./$manifest').name")"
	v="$(node -p "require('./$manifest').version")"
	[[ "$v" == "$version" ]] || fail "$name is $v, core is $version. Use one version for all three."
	[[ "$(node -p "require('./$manifest').private ?? false")" == false ]] || fail "$name is marked private."
	[[ "$(node -p "require('./$manifest').publishConfig?.access")" == public ]] || fail "$name has no publishConfig.access: public."
	[[ "$(node -p "require('./$manifest').repository?.url")" == "git+https://github.com/reallygoodwork/design-ui.git" ]] \
		|| fail "$name's repository.url must be git+https://github.com/reallygoodwork/design-ui.git for provenance."
	if [[ "$p" != core ]]; then
		want="$(node -p "require('./$manifest').dependencies['@reallygoodwork/design-ui-core']")"
		[[ "$want" == "$version" ]] || fail "$name depends on core $want, not $version."
	fi
	if npm view "$name@$version" version >/dev/null 2>&1; then
		echo "  $name@$version is already on npm"
	else
		to_publish+=("$p")
	fi
done
output version "$version"
if [[ ${#to_publish[@]} -eq 0 ]]; then
	ok "version $version is already on npm for all three: nothing to publish"
	summary "### No release\n\nVersion \`$version\` is already on npm. Bump the version in all three packages to publish."
	output publish false
	[[ "$MODE" == local ]] && fail "Nothing to publish. Bump the version."
	exit 0
fi
ok "version $version, to publish: ${to_publish[*]}"
output packages "${to_publish[*]}"

# 4. The code passes, and the packed tarballs work in a fresh app.
bun run lint
bun run test
bun run smoke
ok "lint, tests and smoke test pass"

# 5. Nothing in the tarballs but what we mean to ship.
tarball_for() { echo ".packs/$(ls .packs | grep -- "-$1-$version.tgz")"; }
contents=""
for p in "${PACKAGES[@]}"; do
	tarball="$(tarball_for "$p")"
	unexpected="$(tar tzf "$tarball" | grep -vE '^package/(dist/.+\.(js|d\.ts)|schema/[^/]+\.json|styles\.css|package\.json|README\.md|LICENSE)$' || true)"
	[[ -z "$unexpected" ]] || fail "$tarball has files it shouldn't:\n$unexpected"
	if tar xzOf "$tarball" | grep -qE 'sk-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|PRIVATE KEY-----|/Users/[a-z]|/home/runner'; then
		fail "$tarball contains something that looks like a secret or a local path."
	fi
	files="$(tar tzf "$tarball" | sed 's#^package/##' | grep -v '^dist/' | tr '\n' ' ')"
	line="$(basename "$tarball"): $files+ $(tar tzf "$tarball" | grep -c '^package/dist/') dist files, $(du -h "$tarball" | cut -f1 | tr -d ' ') packed"
	echo "  $line"
	contents+="- $line\n"
done
ok "tarballs contain only build output, schema, styles, README, LICENSE"

names=""
for p in "${to_publish[@]}"; do names+="\`@reallygoodwork/design-ui-$p@$version\` "; done
if [[ "$MODE" == dry-run ]]; then
	summary "### Release $version checks pass\n\nWhen this is on main, the release workflow stages these on npm for your approval: $names\n\n$contents"
	output publish true
	echo "Dry run: nothing published. Would publish: ${to_publish[*]}"
	exit 0
fi

# 6. Local fallback only: publish the exact tarballs that were checked.
read -r -p "Publish $version of ${to_publish[*]} to npm as $user? Type the version to confirm: " answer
[[ "$answer" == "$version" ]] || fail "Not published."
for p in "${to_publish[@]}"; do
	npm publish "$(tarball_for "$p")" --access public
done
ok "published $version: ${to_publish[*]}"
