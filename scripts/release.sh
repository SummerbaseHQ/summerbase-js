#!/bin/sh
# Releases a version of summerbase: npm run release 0.1.1
# Bumps the version on main, commits it, tags it summerbase@<version>, and pushes both.
set -eu

version=${1:?"Usage: npm run release <version>, such as npm run release 0.1.1"}

if [ -n "$(git status --porcelain)" ]; then
  echo "Commit or stash your changes first."
  exit 1
fi
git switch main
git pull --ff-only

npm version "$version" --workspace summerbase
git commit --all --message "Release summerbase $version"
git tag "summerbase@$version"
git push --atomic origin main "summerbase@$version"
