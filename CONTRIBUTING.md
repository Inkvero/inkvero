# Contributing to Inkvero

Thanks for your interest in Inkvero. Bug reports, browser and device reports, documentation fixes and code are all welcome. Before the first npm release the API is not settled yet, so please open an issue to discuss a feature before sending a pull request for it.

By taking part you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md). Security problems are not reported in issues: see [SECURITY.md](SECURITY.md).

## Setup

```sh
git clone https://github.com/Inkvero/inkvero
cd inkvero
npm ci
npm run dev
```

Use Node `^22.22.2 || ^24.15.0 || >=26` (`.nvmrc` pins 26). The repository is an npm workspace:

```
packages/pdf-viewer/   @inkvero/pdf-viewer
packages/pdf-editor/   @inkvero/pdf-editor
packages/core/         the internal package both share (not published)
apps/dev/              the development app (npm run dev), mounting both components
scripts/               Node test scripts and build helpers
docs/                  documentation
```

[docs/architecture.md](docs/architecture.md) explains how the editor works and where things live. Read its [coordinate model](docs/architecture.md#the-coordinate-model) before changing page rendering, export or find and replace.

## Before opening a pull request

```sh
npm run typecheck
npm run lint
npm test              # Node test scripts, CSS scope, copy-assets check, component smoke tests
npm run build         # both packages and the development app
npm run check:bundle  # the viewer bundle carries no editor code
```

CI runs the same commands on Node 22, 24 and 26.

- Everything is TypeScript with `strict` on.
- Add or update a check in the test script for the engine you change (`scripts/test-*.mjs`), or in a package's smoke test (`packages/*/test`) for a change to a component's props or handle. See [docs/testing.md](docs/testing.md) for what each script covers and which optional tools (Poppler, OpenSSL) give the fullest run.
- UI changes have no automated browser tests beyond the smoke tests: check them by hand with `npm run dev` and say in the pull request which browser you used.
- Styles go into the package's `src/styles/`; every rule must stay under the component's root class (the test runner checks it), and colours use the `--inkvero-*` custom properties.
- The viewer must not import editor modules or editor dependencies; code both need goes into `packages/core` (`npm run check:bundle` checks the build).
- A change to a published package needs a changeset (`npx changeset`, see [.changeset/README.md](.changeset/README.md)).
- If the change affects what users can do, update the docs in the same pull request: [docs/features.md](docs/features.md), and [docs/known-limits.md](docs/known-limits.md) for anything it does not do.

### Changes to security-relevant features

Redaction, password protection, digital signatures and recovery copies are features people rely on to protect information. Pull requests that touch them (the `redact`, `redactFonts`, `crypt`, `sign` and `autosave` modules, and the save pipeline in `export` and `actions`):

- must keep [docs/known-limits.md](docs/known-limits.md) accurate: a limit that is removed, added or changed is updated there;
- need a test that shows the content really is gone (for redaction), or that an independent tool agrees (Poppler, OpenSSL);
- should explain in the description what was checked and how.

## Dependencies

Inkvero runs entirely in the browser and should stay small. A new runtime dependency needs a reason in the pull request description, a licence compatible with Apache-2.0, and an entry in [docs/third-party-licenses.md](docs/third-party-licenses.md) (and in [NOTICE](NOTICE) if its licence asks for attribution). A dependency must never fetch anything from the network at run time.

The same applies to bundled assets such as fonts, language data and test fixtures: only material we are allowed to redistribute, with its licence.

## Licence and file headers

Inkvero is licensed under the [Apache License 2.0](LICENSE). By submitting a contribution you agree that it is licensed under the same terms (section 5 of the licence); there is no separate contributor licence agreement.

New source files start with this short header:

```ts
// Copyright 2026 The Inkvero Authors
// SPDX-License-Identifier: Apache-2.0
```

Use the year the file was created, and keep the header of an existing file as it is. Code copied or adapted from another project keeps that project's copyright notice and licence; say so in the pull request.

## Commits and pull requests

- Keep a pull request to one topic. Small pull requests are reviewed faster.
- Write commit messages in the imperative ("Fix crop of rotated pages"), with a short body when the reason is not obvious.
- Link the issue the pull request resolves (`Resolves #123`).

## Reporting bugs

Use the [bug report form](https://github.com/Inkvero/inkvero/issues/new/choose). The most useful reports include the package and version, the browser and operating system, the steps to reproduce, and, if you can share it, a PDF that shows the problem. Please do not attach documents with personal or confidential content; a file made to reproduce the problem is best.
