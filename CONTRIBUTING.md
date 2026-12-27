# Develop npm-actions

Clone this repository and use Node.js 24 ([`.node-version`](.node-version)), the
runtime the published Action uses. pnpm stops before installing or running a
script when Node.js is older than 24 or when `node_modules` no longer matches the
lockfile; rerun `corepack pnpm install --frozen-lockfile` after dependency
changes. With Corepack on `PATH`, it selects the pnpm version in the
`packageManager` field. Consumers call the [GitHub Action](README.md); they do not
need this repository's development dependencies.

## Validate a change

From the repository root:

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm run verify:versions
corepack pnpm run typecheck
corepack pnpm test
corepack pnpm run verify:dist
python3 test/release-inputs.py
python3 test/release-reuse.py
python3 test/ci-contract.py
python3 test/release-preparation.py
python3 test/verify-shared.py
python3 scripts/verify-shared.py --remote
```

`verify:versions` checks dependency pins, lockfile consistency, SHA-512 integrity
format, toolchain identities and full-SHA workflow refs without querying upstream
latest versions. `verify:dist` independently rebuilds the checked-in bundles and
compares their bytes. See [IMPLEMENTATION.md](IMPLEMENTATION.md#tests-and-ownership)
for toolchain, packing and native integration checks and their environment needs.

The [CI workflow](.github/workflows/check.yml) defines the platform/runtime matrix
and required checks. Local checks do not establish real npm OIDC publication or
execution on other operating systems.

## Maintain dependencies

`corepack pnpm run verify:latest` also compares pins with compatible upstream
releases. The weekly or manually dispatched `Dependency maintenance` workflow runs
it. New upstream releases produce warnings; invalid pins, lockfile mismatches,
integrity errors and failed registry requests fail validation. Toolchain integration
checks downloaded bytes against the pinned SHA-512 digests.

## Change shared release files

The files listed in [`scripts/shared.lock.json`](scripts/shared.lock.json) are
copies of release scripts, tests and workflows from `releaseway/actions`. Do not
edit them here. Change them in `releaseway/actions`, push it to `main`, run its
`scripts/sync-shared.py --to <this checkout>`, then commit and push the result
here.

The CI `docs` job runs `scripts/verify-shared.py --remote`. It fails when a copy
differs from the lock, when copies are behind `releaseway/actions` `main`, or
when the lock records a commit that is not on that `main` yet. A shared change
in `releaseway/actions` therefore blocks this repository's CI and tag releases
until it is synced here. When `releaseway/actions` cannot be fetched, the
`--remote` comparison fails and reports that it could not check.

## Approve an automation release

Full automation releases require exact-SHA branch CI and two fresh `acceptance-runs`:
staged submission and direct native publication. At least one exercises tag-derived
prereleases. Direct acceptance compares planned SHA-512 with installed bytes and
runs the required Node consumer matrix. See the
[candidate guide](https://github.com/releaseway/release-fixture#candidate-release-readiness)
for retention, read permissions and retries.

The repository release workflow preserves approval in an immutable
`releaseway-evidence.json` asset. This is approval for the npm-actions automation
release, separate from a product's npm publication. See
[archive authentication, offline replay and recovery](https://github.com/releaseway/actions/blob/main/docs/release-evidence.md).
Historical approvals retain their original identities and policy.

Documentation-only releases can omit acceptance IDs when the verifier proves that
all execution and verification inputs match an authenticated full approval.
Current document checks, tag binding and asset authentication still run. Tags reuse
branch CI, and publication consumes its result without repeating the suite.
PRs use representative native combinations; full release CI retains all supported
Node/platform pairs. See the archive guide for bootstrap, revocation and forced
full verification. An older archive alone cannot enable the new reuse policy.

To let the release workflow create the tag, dispatch it with the new `tag` and the
candidate's full `commit` SHA on `main`. It checks the CI and acceptance evidence first
and creates the tag only when they pass. The tag never moves: a retry accepts the same
binding and rejects another commit. Omit `commit` to publish a tag you pushed yourself.

Read the publication summary to distinguish the reused approval from this candidate:
`original SHA` and `original verification` identify the full campaign, while
`current CI` identifies this candidate's checks. `verification` reports whether the
release used a fresh full approval or an equivalent approval.

## Profile source-state checks

Mutation checks inspect the whole worktree after every pack, including ignored
build outputs, symlinks and modes. Files larger than 1 MiB are hashed as a stream.
Compare with a saved baseline implementation using the same supported Node runtime:

```sh
node --experimental-strip-types scripts/benchmark-source-state.mjs /path/to/baseline.ts
```

The baseline needs the same `fast-glob` dependency. Results include elapsed time,
peak RSS, digest and regular-file payload bytes. Compare matched workloads and
verify equal digests; the benchmark retains the snapshot checks.
