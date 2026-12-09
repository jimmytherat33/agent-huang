# Agent Huang — agent-ext-chromefree

## Versioning rule

Every change to this extension MUST bump the version (semver, patch by default),
e.g. `0.4.2` -> `0.4.3`.

Update the version in all of these:

- `package.json`
- `manifest-firefox.json`
- `README.md` (release zip link)

`manifest.json` is generated from `manifest-firefox.json` by the build, so do not
edit it by hand — rebuild instead.

## Build & test

- Build (regenerates `manifest.json` + `lib/background.bundle.js`): `npm run build`
- Test: `npm test`

The tests load `lib/background.bundle.js`, so always rebuild after editing
`lib/*.js` before running tests or reloading the extension.
