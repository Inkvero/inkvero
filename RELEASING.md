# Releasing

**Pull request → merge to `main` → publish to npm.** Merging is the approval. A release is just a pull request that changes the package version. When it merges, `.github/workflows/release.yml` publishes that version to npm with trusted publishing (OIDC, no npm token, provenance attached automatically). Then it creates the `v<version>` tag and a GitHub Release.

Two packages are published:

| Package | Directory |
| --- | --- |
| `@inkvero/pdf-viewer` | `packages/pdf-viewer` |
| `@inkvero/pdf-editor` | `packages/pdf-editor` |

They always carry the same version (`fixed` in `.changeset/config.json`), so it is easy to tell which viewer matches which editor, and one tag and one GitHub Release cover both. Each package has its own `CHANGELOG.md`.

The internal shared package (`packages/core`, `@inkvero/core`, compiled into both packages), the development app (`apps/dev`) and the workspace root are private and never published.

## 1. Add a changeset to your pull request

Every pull request that changes a published package adds a changeset:

```sh
npx changeset
```

Pick the packages it affects, choose the bump (patch, minor, major) and write one line for the changelog. This creates a small Markdown file in `.changeset/`; commit it with your change. A change to the shared internal package needs a changeset for the published package (or both) whose behaviour it changes. Pull requests that only touch docs, CI or the development app need no changeset.

Before 1.0, a breaking change is a **minor** bump and everything else a patch.

Merging a pull request with only a changeset publishes nothing. The version doesn't change until a release pull request.

## 2. Cut a release pull request

When a release makes sense (a maintainer decides):

```sh
git switch -c release-<version> origin/main
npm run version-packages     # changeset version + lockfile sync
git diff                     # review the version bump and the CHANGELOG.md files
```

`npm run version-packages` runs `changeset version`, which:

- consumes the pending changesets,
- bumps `packages/pdf-viewer/package.json` and `packages/pdf-editor/package.json` to the same new version,
- writes each package's `CHANGELOG.md`,
- updates the workspaces that depend on them.

It then runs `npm install --package-lock-only`. Without that step, `package-lock.json` would still list the old version, and `npm ci` (in CI and in the release job) would fail.

Open the pull request. Its **Release dry run** CI job shows what merging would do. The "Release preview" step says, for each package, which version would be published, or "no release". The job also runs `npm publish --dry-run` for both packages with the dist-tag that would be used.

## 3. Prereleases (pre mode)

```sh
npx changeset pre enter alpha     # or beta / rc; commit .changeset/pre.json
npm run version-packages          # 0.2.0-alpha.0, 0.2.0-alpha.1, ...
npx changeset pre exit            # when the final 0.2.0 is next
npm run version-packages          # 0.2.0
```

Any version with a prerelease part (`-alpha.1`, `-beta.0`, ...) is published with `--tag next` and marked as a prerelease on GitHub, so `npm install @inkvero/pdf-editor` does not pick it up. A plain version (`0.2.0`) goes to `latest`.

## 4. What happens on merge

On every push to `main`, the `Release` job (environment `npm`, `main` only) runs `scripts/release-check.mjs` for each package. A package is published only if **both** hold:

1. its version differs from the previous commit (`HEAD~1`), and
2. `<name>@<version>` is not on npm yet.

Otherwise it stops with "no release" in the job summary. That covers docs and feature merges and re-runs after a successful publish.

For a release, the job then:

1. runs `npm ci`, installs the tools the tests compare against (as in `ci.yml`), then `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` and `npm run check:bundle`,
2. runs `npm publish ./packages/pdf-viewer --tag next|latest`, then the same for `packages/pdf-editor`,
3. runs `gh release create v<version>`, which creates the tag on the merge commit. The notes are that version's sections of the two `CHANGELOG.md` files.

The job fails before anything is published if the two packages do not have the same version. It also checks that npm is at least 11.5.1, which trusted publishing requires.

Re-running the job is safe:

- After a failed publish, the version is still unpublished, so the re-run publishes. If only one package got out, the re-run publishes the other.
- After a successful publish but a failed tag/Release step, the re-run skips publishing and creates the missing tag and Release.
- If everything already succeeded, the re-run does nothing.

### Recovery: run the release by hand

A re-run repeats the original push, so it can't help when the version is no longer "new" relative to `HEAD~1`. For example, the release job failed before publishing, and a fix for the job itself was merged afterwards. For that case, `release.yml` can also be started manually:

```sh
gh workflow run release.yml --ref main
```

(or Actions → Release → Run workflow, branch `main`.)

A manual run publishes the current version of each package on `main` **if it is not on npm yet**, even when it did not change in the last commit. It also requires that version to have a `## <version>` section in the package's `CHANGELOG.md`, that is, a version cut by `npm run version-packages`. Without one, the run fails with "manual run refused: CHANGELOG.md has no \"## <version>\" section …" and publishes and tags nothing, so a scaffold or hand-edited version can't be published by hand. If a version is already on npm, it is not published again, and the run only creates the `v<version>` tag and GitHub Release if they are missing. npm errors other than "not found" still fail the job, as on a push. The run is limited to `main`, both by the job's `if` and by the `npm` environment's branch policy.

Trusted publishing checks the **workflow file name** (`release.yml`) and the environment (`npm`), not the event that started it. A manual run is the same file in the same environment, so it publishes exactly like a push. The tag and Release point at the commit that was built: the tip of `main` when the run started.

## 5. One-time setup (maintainers)

Trusted publishing is configured on npmjs.com, not in this repository, and only for a package that already exists there. So the very first version, `0.1.0`, is published once by hand, and everything after it goes through the flow above.

1. First version, from a maintainer's terminal on an up-to-date `main` (npm asks for two-factor authentication):

   ```sh
   npm ci && npm run typecheck && npm run lint && npm test && npm run build && npm run check:bundle
   npm publish ./packages/pdf-viewer --access public
   npm publish ./packages/pdf-editor --access public
   ```

2. For **each** of the two packages: npmjs.com → the package → Settings → **Trusted publishing** → GitHub Actions:
   - Organization or user: `Inkvero`
   - Repository: `inkvero`
   - Workflow filename: `release.yml`
   - Environment: `npm`

   npm doesn't validate the fields when you save, and it expires a trusted publisher config that goes unused for 2 days, so the next step should follow on the same day.
3. Start the workflow by hand (`gh workflow run release.yml --ref main`). Both versions are on npm already, so it publishes nothing and creates the `v0.1.0` tag and GitHub Release. (This run does not exercise trusted publishing; the first release pull request does. If the config has expired by then, save it again before merging.)
4. Then, under each package's Settings → Publishing access, choose **Require two-factor authentication and disallow tokens**. Trusted publishing keeps working; tokens stop working.

The `npm` GitHub environment is limited to `main`. Error `E404` ("could not be found or you do not have permission to access it"), `ENEEDAUTH` or `E403` on publish usually means that package has no trusted publisher saved, or one of the four fields doesn't match exactly (it's case-sensitive). Each package has its own setting: one can publish while the other is refused. Nothing is published by a refused step; save the setting and re-run the job.
