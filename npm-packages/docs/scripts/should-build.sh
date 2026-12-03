#!/usr/bin/env bash
# Vercel ignored build step: exit 0 to skip the build, exit 1 to proceed.
# https://vercel.com/docs/project-configuration/git-settings#ignored-build-step
#
# Watched paths are derived from docs build inputs in docusaurus.config.ts:
# - npm-packages/docs/ (the docs site itself)
# - npm-packages/convex/src/{browser,server,react,react-auth0,react-clerk,nextjs,values}/ (TypeDoc entry points)
# - npm-packages/convex/src/{common,type_utils.ts} (cross-imported by TypeDoc entry points)
# - npm-packages/convex/tsconfig.json (TypeDoc config)
# - npm-packages/convex/src/cli/ and scripts/generate-cli-docs.ts (CLI reference)
# - npm-packages/convex/package.json (its version picks the release that
#   production documents, see scripts/reference-source.js)
# - npm-packages/@convex-dev/platform/*-openapi.json (OpenAPI specs)
# - crates/convex/examples/quickstart/ (Rust quickstart snippets)

WATCHED_PATHS=(
  npm-packages/docs/
  npm-packages/convex/src/browser/
  npm-packages/convex/src/server/
  npm-packages/convex/src/react/
  npm-packages/convex/src/react-auth0/
  npm-packages/convex/src/react-clerk/
  npm-packages/convex/src/nextjs/
  npm-packages/convex/src/values/
  npm-packages/convex/src/common/
  npm-packages/convex/src/type_utils.ts
  npm-packages/convex/tsconfig.json
  npm-packages/convex/src/cli/
  npm-packages/convex/scripts/generate-cli-docs.ts
  npm-packages/convex/package.json
  npm-packages/@convex-dev/platform/management-openapi.json
  npm-packages/@convex-dev/platform/public-deployment-openapi.json
  npm-packages/@convex-dev/platform/deployment-openapi.json
  crates/convex/examples/quickstart/
)

# Vercel runs this from the project's root directory, npm-packages/docs, and the
# watched paths are relative to the repo root.
cd "$(git rev-parse --show-toplevel)" || exit 1

# Without a token, the fetches below fail and the build proceeds, where the
# build command fails on the same check.
bash npm-packages/docs/scripts/vercel-git-origin.sh

COMMIT_REF="${VERCEL_GIT_COMMIT_SHA:-HEAD}"
# Vercel deploys every non-production branch as a preview. Production
# (`release`) and `main` are long-lived, so they're compared against their own
# last deployment instead.
if [ "$VERCEL_ENV" = "production" ] || [ "$VERCEL_GIT_COMMIT_REF" = "main" ]; then
  CONTEXT="branch-deploy"
else
  CONTEXT="deploy-preview"
fi

echo ""
echo "========================================"
echo "  Docs ignore script (should-build.sh)"
echo "========================================"
echo ""
echo "Context: ${CONTEXT:-<empty>}"
echo "Commit:  ${COMMIT_REF:-<empty>}"

# Production also builds once the release of the documented `convex` version
# is tagged, whether or not a watched path changed: the reference pages
# document the tagged commit (see scripts/reference-source.js), and pushing an
# `npm/X.Y.Z` tag redeploys production. Each production build publishes the
# commit it documents at REFERENCE_SOURCE_URL; when it can't be read, the build
# proceeds.
if [ "$VERCEL_ENV" = "production" ]; then
  REFERENCE_SOURCE_URL="https://docs.convex.dev/api/_internal/reference-source.txt"

  proceed() {
    echo ""
    echo "Result: $1, proceeding with build"
    echo "========================================"
    exit 1
  }

  if ! live_commit=$(curl --fail --silent --show-error --max-time 10 "$REFERENCE_SOURCE_URL" | tr -d '[:space:]') ||
    ! [[ "$live_commit" =~ ^[0-9a-f]{40}$ ]]; then
    proceed "could not read the commit production documents from $REFERENCE_SOURCE_URL"
  fi
  echo "Live:    $live_commit"

  if ! version=$(node -p 'require("./npm-packages/convex/package.json").version') || [ -z "$version" ]; then
    proceed "could not read the convex version"
  fi
  tag="npm/$version"

  # --exit-code exits with 2 when no ref matches. An annotated tag is listed
  # with its peeled commit as `<tag>^{}`, which sorts after the tag itself; a
  # lightweight tag is listed only as the commit.
  tag_refs=$(git ls-remote --exit-code origin "refs/tags/$tag" "refs/tags/$tag^{}")
  status=$?
  if [ "$status" -eq 2 ]; then
    echo "Release: $tag is not tagged yet"
  elif [ "$status" -ne 0 ]; then
    # The ignore step can only skip or proceed. The build looks up the same tag
    # (scripts/reference-source.js) and fails the deployment on this error.
    proceed "could not look up $tag on origin (the build fails on the same lookup)"
  else
    tag_commit=$(printf '%s\n' "$tag_refs" | sort -k2 | tail -1 | cut -f1)
    echo "Release: $tag at $tag_commit"
    if [ "$live_commit" != "$tag_commit" ]; then
      proceed "production documents another commit than $tag"
    fi
  fi
fi

if [ "$CONTEXT" = "deploy-preview" ]; then
  # Deploy preview (PR): compare the PR's changes against its fork point from
  # main. This answers "does this PR touch docs?" without being affected by
  # unrelated changes on main.
  echo "Mode:    deploy-preview (merge-base with origin/main)"
  # Fetch main's full history so merge-base can reach the PR's fork point. Avoid
  # --depth=1: it grafts main's tip shallow, leaving merge-base nothing to find.
  # --unshallow recovers an already-shallow cache; on a complete repo it errors
  # and falls through to a normal fetch.
  git fetch origin main --unshallow 2>/dev/null || git fetch origin main 2>/dev/null
  base=$(git merge-base HEAD origin/main 2>/dev/null)
else
  # Branch deploy (main, release): compare against VERCEL_GIT_PREVIOUS_SHA,
  # the commit of this branch's last successful deployment, which catches all
  # changes since that deploy, not just the latest single commit.
  #
  # If it's missing or equals COMMIT_REF (no prior deployment), there's
  # nothing meaningful to diff against, so force the build.
  echo "Mode:    branch-deploy (VERCEL_GIT_PREVIOUS_SHA)"
  if [ -z "$VERCEL_GIT_PREVIOUS_SHA" ] || [ "$VERCEL_GIT_PREVIOUS_SHA" = "$COMMIT_REF" ]; then
    echo ""
    echo "No usable previous deployment (VERCEL_GIT_PREVIOUS_SHA=${VERCEL_GIT_PREVIOUS_SHA:-<empty>}), proceeding with build"
    echo "========================================"
    exit 1
  fi
  base="$VERCEL_GIT_PREVIOUS_SHA"
fi

# Resolve both refs to full SHAs for unambiguous logging.
base_sha=$(git rev-parse "$base" 2>/dev/null)
commit_sha=$(git rev-parse "$COMMIT_REF" 2>/dev/null)

if [ -z "$base_sha" ]; then
  echo ""
  echo "Could not determine base ref, proceeding with build"
  echo "========================================"
  exit 1
fi

echo ""
echo "Base:    $base_sha"
echo "Head:    $commit_sha"
echo ""
echo "Watched paths:"
for p in "${WATCHED_PATHS[@]}"; do
  echo "  $p"
done

echo ""
echo "To reproduce locally:"
echo "  git diff --name-only $base_sha $commit_sha -- ${WATCHED_PATHS[*]}"

echo ""
if git diff --quiet "$base_sha" "$commit_sha" -- "${WATCHED_PATHS[@]}"; then
  echo "Result: no docs-relevant changes found, skipping build"
  echo ""
  echo "========================================"
  exit 0
else
  echo "Result: docs-relevant changes detected, proceeding with build"
  echo ""
  git diff --name-only "$base_sha" "$commit_sha" -- "${WATCHED_PATHS[@]}" | while read -r f; do
    echo "  $f"
  done
  echo ""
  echo "========================================"
  exit 1
fi
