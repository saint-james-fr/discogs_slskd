#!/usr/bin/env bash
# Rebases open PR branches onto develop (and arch stack onto its parent). Requires force-with-lease (run locally).
set -euo pipefail
cd "$(dirname "$0")/.."

git fetch origin develop

linear_develop="${1:-}"
if [[ -n "$linear_develop" ]]; then
  echo "Pointing origin/develop at $linear_develop (drop merge commit)"
  git push --force-with-lease origin "${linear_develop}:develop"
  git fetch origin develop
fi

rebase_ff() {
  local branch="$1" onto="$2"
  echo "=== rebase $branch onto $onto ==="
  git checkout "$branch"
  git pull --ff-only origin "$branch"
  git rebase "$onto"
  git push --force-with-lease origin "$branch"
}

rebase_ff fix/activity-timeline-order origin/develop
rebase_ff feat/release-discogs-cover-menu origin/develop
rebase_ff arch/01-library-health-scan origin/develop
git fetch origin
rebase_ff arch/02-hero-primary-action origin/arch/01-library-health-scan
rebase_ff arch/03-release-dto-mappers origin/arch/02-hero-primary-action
rebase_ff arch/04-remove-release-note origin/arch/03-release-dto-mappers
rebase_ff arch/05-plan-track-availability origin/arch/04-remove-release-note
rebase_ff arch/06-job-runner-note origin/arch/05-plan-track-availability
echo "Done."