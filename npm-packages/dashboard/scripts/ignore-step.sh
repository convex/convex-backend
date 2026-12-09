#!/usr/bin/env bash
if [[ "${VERCEL_GIT_COMMIT_REF}" =~ ^(mergify|tmp-mergify)/ ]] ; then
    # Always skip temporary mergify branches.
    echo "🛑 - Build canceled on mergify branch"
    exit 0;
elif [[ "${VERCEL_ENV}" == "production" ]] ; then
    # Proceed with the build
    echo "✅ - Build can proceed on production branch"
    exit 1;
elif [[ "${VERCEL_GIT_COMMIT_REF}" == "release" ]] ; then
    # Proceed with the build
    echo "✅ - Build can proceed on release branch"
    exit 1;
else
    # Only build if the dashboard packages or the design system changed since
    # this branch's last deployment. VERCEL_GIT_PREVIOUS_SHA is the commit of
    # that deployment; skipped builds don't move it, so the diff covers every
    # commit pushed since. Vercel's clone has no remote to fetch from and keeps
    # only the last 10 commits, so the diff falls back to the latest commit when
    # that deployment isn't among them: a branch's first push, a rebase, or a
    # long series of skipped pushes.
    if [[ -n "${VERCEL_GIT_PREVIOUS_SHA}" ]] \
        && git merge-base --is-ancestor "${VERCEL_GIT_PREVIOUS_SHA}" HEAD 2>/dev/null ; then
        base="${VERCEL_GIT_PREVIOUS_SHA}"
        echo "Comparing HEAD with ${base}, this branch's last deployment"
    elif git rev-parse --quiet --verify "HEAD^{commit}^" >/dev/null ; then
        base="HEAD^"
        echo "Comparing HEAD with its parent: the last deployment (${VERCEL_GIT_PREVIOUS_SHA:-none}) isn't in the clone"
    else
        echo "🛑 - Build canceled: the clone has no commit to compare with"
        exit 0;
    fi
    git diff "${base}" HEAD --quiet -- ../dashboard ../dashboard-common ../dashboard-self-hosted ../dashboard-storybook ../@convex-dev/design-system && echo "🛑 - Build canceled"
fi
