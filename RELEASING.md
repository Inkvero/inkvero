# Releasing

**Pull request with a changeset → merge → "Version packages" pull request → merge → publish to npm.** Merging is the approval. Versions and changelogs are managed with [Changesets](https://github.com/changesets/changesets), and `.github/workflows/release.yml` does the rest.

Two packages are published:

| Package | Directory |
| --- | --- |
| `@inkvero/pdf-viewer` | `packages/pdf-viewer` |
| `@inkvero/pdf-editor` | `packages/pdf-editor` |

The internal shared package (`packages/core`, `@inkvero/core`, compiled into both packages), the development app (`apps/dev`) and the workspace root are private and never published. The two published packages are *linked* in `.changeset/config.json`: when both are released together they get the same version, so it is easy to tell which viewer matches which editor. Each package has its own `CHANGELOG.md`.

## 1. Add a changeset to your pull request

Every pull request that changes a published package adds a changeset:

```sh
npx changeset
```

Pick the packages it affects, choose the bump for each (patch, minor, major) and write one line for the changelog. This creates a small Markdown file in `.changeset/`; commit it with your change. A change to the shared internal package needs a changeset for the published package (or both) whose behaviour it changes. Pull requests that only touch docs, CI or the development app need no changeset.

Before 1.0, a breaking change is a **minor** bump and everything else a patch.

Merging a pull request with only a changeset publishes nothing.

## 2. The "Version packages" pull request

On every push to `main` with pending changesets, the `Release` workflow opens (or updates) a pull request called **Version packages**. It runs `npm run version-packages` (`changeset version`, then `npm install --package-lock-only`), which:

- consumes the pending changesets,
- bumps the `version` of each affected package and of the workspaces that depend on it,
- writes each package's `CHANGELOG.md`,
- updates `package-lock.json` (so `npm ci` keeps working).

Review the version numbers and changelogs in that pull request. When a release makes sense, merge it.

## 3. What happens on merge

When the "Version packages" pull request is merged there are no pending changesets, so the workflow:

1. runs `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` and `npm run check:bundle`;
2. runs `npm run release` (`changeset publish`), which publishes every package whose current version is not on npm yet (`changeset publish`), with [npm provenance](https://docs.npmjs.com/generating-provenance-statements);
3. creates a git tag (`@inkvero/pdf-editor@<version>`, `@inkvero/pdf-viewer@<version>`) and a GitHub Release for each published package, with that version's changelog section as notes.

Re-running the job is safe: a version that is already on npm is skipped, and missing tags and Releases are created.

## 4. Prereleases (pre mode)

The first releases go out as prereleases on the `next` dist-tag, so `npm install @inkvero/pdf-editor` does not pick them up until 1.0 is final.

```sh
git switch -c enter-pre origin/main
npx changeset pre enter alpha     # writes .changeset/pre.json
git commit -am "Enter alpha prerelease mode"
```

Merge that pull request. From then on, the "Version packages" pull request produces `-alpha.0`, `-alpha.1`, … and `changeset publish` uses the `next` dist-tag. To move from alpha to beta or rc, change `"tag"` in `.changeset/pre.json` in a pull request. To leave pre mode for the final release:

```sh
npx changeset pre exit
```

The next "Version packages" pull request then has the plain version, with every changeset since pre mode was entered in its changelog, and publishes to `latest`.

## 5. One-time setup (maintainers)

The release workflow does nothing until the `NPM_TOKEN` secret exists. Before the first release:

1. Create the `@inkvero` organisation on npmjs.com (if it is not there yet) and an **automation** or **granular** access token that can publish `@inkvero/*` packages.
2. In the GitHub repository, add it as the secret `NPM_TOKEN` (Settings → Secrets and variables → Actions, or as a secret of the `npm` environment).
3. Limit the `npm` environment to the `main` branch (Settings → Environments → npm → Deployment branches).
4. Allow the workflow to open pull requests: Settings → Actions → General → Workflow permissions → **Allow GitHub Actions to create and approve pull requests**.
5. Enter pre mode (§4) if the first release is a prerelease, then merge the first "Version packages" pull request and check that the `Release` job published both packages.

Later, npm [trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC, no long-lived token) can replace the token: configure it on npmjs.com for each package (repository `Inkvero/inkvero`, workflow `release.yml`, environment `npm`), then remove the `NPM_TOKEN` guard from the workflow and delete the secret.
