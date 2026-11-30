# Changesets

Each pull request that changes a published package (`@inkvero/pdf-viewer`, `@inkvero/pdf-editor`, or the internal package they share) adds one changeset:

```sh
npx changeset
```

Pick the packages it affects, the bump for each (patch, minor or major) and write one line for the changelog. A change to the internal shared package needs a changeset for whichever published package it changes for users. Docs-, CI- and dev-app-only pull requests need none. See [RELEASING.md](../RELEASING.md) for how a release is cut and published.
