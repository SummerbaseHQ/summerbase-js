# summerbase-js

Summerbase's JavaScript packages, as an npm workspaces monorepo. The root holds the shared Biome, TypeScript and CI config; packages live in `packages/`.

- `packages/summerbase`: the Summerbase SDK for Node.js and other server runtimes. It will eventually cover the whole Summerbase API. This first version only sends events to `POST /v1/events`, queued and batched.

Wrappers for AI SDKs and others may join later as their own packages.

The customer guide for sending costs, which covers this package, is [Sending costs from your code](https://summerbase.com/docs/cost-tracking/custom). Keep the README consistent with it.

## Rules

- Keep it simple. Build nothing for the future: no generator, no resource classes, no plugin points, no options beyond what users need now.
- In `summerbase`, all code lives in `src/index.ts`. The `Summerbase` class holds the API key and `baseUrl` (the API's root), and one private `request` function adds the key and joins a path to that root. Code for an endpoint, such as the events queue, calls `request` with its path.
- No runtime dependencies. Use only `fetch` and other globals available on Node 18+, Edge, Bun, Deno and Workers. Don't import `node:*` modules. Node 18 has no global `crypto` in ES modules, which is why `randomKey` has a fallback.
- Describe the API only as a customer sees it: its paths, fields and responses. Code, comments, docs and tests never mention Summerbase's internal systems, modules or tickets.
- The API types (`SummerbaseEvent`, `EventsRequest`, `EventsResponse`, `EventsWarning`) are written by hand from the API reference for [`POST /v1/events`](https://summerbase.com/docs/api/operations/create-events). Check changes against it. Keep field names exactly as the API has them (`event_type`, `currency_code`). Nothing is generated.
- `apiKey` and `currencyCode` are required: the constructor throws when the key is empty or `currencyCode` isn't 3 characters, unless `disabled: true`, which makes `track` and `flush` do nothing. `track` fills in `currencyCode` for an event without `currency_code`; there's no hard-coded currency.
- `track` takes no `occurred_at`: it stamps each event with `new Date().toISOString()` when called, and that time is sent unchanged however late the batch goes out. Callers with their own times will get a separate function later; don't add a time to `track`.
- `track` never throws and never blocks. Delivery failures are logged with `console.warn` and dropped.
- The packages are for every customer. Code, READMEs, tests and examples never mention a particular customer; use generic names such as `acme`.
- They are 0.x while the API is a preview, so a minor version may break.
- Use npm, not pnpm or yarn. Commit `package-lock.json`.

## Commands

From the root:

- `npm run check`: Biome lint and format check, then `tsc --noEmit` in each package.
- `npm run format`: apply Biome fixes.
- `npm test`: each package's Vitest unit tests, against a fake `fetch`.
- `npm run build`: tsdown in each package, to ESM and CommonJS with types in `dist`.

In `packages/summerbase`:

- `npm run test:e2e`: the end-to-end test in `e2e`, through the SDK against a real API. It needs `SUMMERBASE_E2E_API_KEY` (a test project's key) and fails without it; `SUMMERBASE_E2E_BASE_URL` sets the server. It never runs in `npm test` or CI.

CI (`.github/workflows/ci.yml`) runs check, build and test on every push, in one job named `check`.

**An agent runs `npm run test:e2e` only against a local Summerbase server, never against api.summerbase.com or any other deployed environment.** This applies to every agent. Developers may run it on their own machine against a test project.

## Git workflow

Every change reaches `main` through a pull request that Sebastian (`@sebastianseilund`) reviews and merges.

- Each thread works on a branch of its own. If a thread starts on `main`, create `amp/<short-description>` before its first commit. Never push to `main`, and never merge a pull request: Sebastian merges.
- At the end of every turn that changed files, commit and push the branch without being asked. If the branch has no pull request yet, open one, ready for review rather than as a draft. Later turns push to the same branch.
- When `main` has moved in a way that conflicts with the branch, rebase onto `origin/main` and push with `--force-with-lease`.
- Keep each commit to one logical change.
- A pull request that changes what a package's users get, such as its code, types or README, adds a changeset (see Releases). One that changes only tests, CI or repository files adds none.
- Pull requests land as one squashed commit, whose message is the pull request's title and description. Write them for someone reading `main`'s history: what changed and why, then what the reviewer should look at. When a later turn changes what the pull request does, update the description to match. End the description with `Amp-Thread-ID: <the thread's URL>`.
- Comments and reviews on the pull request reach the thread. Do what they ask, push, and reply in the thread, not on GitHub.
- The CI job `check` must pass before a pull request can merge, so don't rename it.
- Only Sebastian and the release workflow create, move or delete tags, and GitHub refuses tags from anyone else, agents included. An agent never tags or releases. When a change is ready to release, say so, and Sebastian releases it.

## Releases

Releases use [Changesets](https://changesets.dev). An agent never bumps a package's version, edits a `CHANGELOG.md`, publishes to npm, or pushes a tag.

- A changeset is a Markdown file in `.changeset/` that names each package the pull request changes, its bump, and a summary for the changelog. Write it by hand, as `npx changeset` asks questions interactively. Biome skips `.changeset/`, because its Markdown formatter would break the frontmatter:

  ```md
  ---
  "summerbase": patch
  ---

  `track` no longer drops events whose cost is a negative number.
  ```

  Write the summary for the package's users: what they get or must change, not how the code changed. While a package is 0.x, use `minor` for a change that may break callers and `patch` for everything else.
- On every push to `main`, `.github/workflows/release.yml` collects the pending changesets into one "Release packages" pull request, which bumps the versions and writes each package's `CHANGELOG.md`.
- When Sebastian merges that pull request, the same workflow stages each new version on npm through trusted publishing, without a token, tags it (such as `summerbase@0.1.1`) and creates a GitHub release. `prepack` builds `dist` first. A version goes live only when Sebastian approves it with 2FA on npmjs.com.
- npm's trusted publisher names `release.yml` and its `release` environment, so don't rename either.

## Style

- Biome formats the code: no semicolons, double quotes, 2 spaces.
- Tests run against a fake `fetch` (`vi.stubGlobal`) with fake timers. Write the expected requests by hand from the API contract, not from the implementation.
