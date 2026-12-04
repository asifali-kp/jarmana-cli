# Releasing Jarmana

## Release Checklist

1. Bump `version` in `package.json` (e.g. `1.1.3`).
2. Add a `## [X.Y.Z] - YYYY-MM-DD` section to `CHANGELOG.md` summarizing the changes.
3. Commit the version bump and changelog update.
4. Run the release gate locally on Windows:
   ```powershell
   npm run verify
   ```
5. Create and push the matching version tag:
   ```powershell
   git tag vX.Y.Z
   git push origin main --tags
   ```
6. Wait for the `Release` GitHub Actions workflow to publish to npm with provenance (`--provenance`) and create the GitHub Release.

## Release Gates (`npm run verify`)

`npm run verify` runs [`scripts/verify-release.mjs`](../scripts/verify-release.mjs) and stops at the first failure:

| Gate | What it checks |
| --- | --- |
| `git-clean` | `git status --porcelain` is empty (skipped when `VERIFY_ALLOW_DIRTY=1`). |
| `version-changelog` | `CHANGELOG.md` contains a `## [<version>]` heading matching `package.json`. |
| `check` | `npm run check` syntax-checks every `.mjs` file in `bin/` and `src/`. |
| `test` | `npm test` runs the `node:test` suite. |
| `smoke-pack` | `node scripts/smoke-pack.mjs` packs a real tarball, verifies the `files` whitelist and exclusions (`test/`, `.github/`, `scripts/`, `docs/`, `.env*`), installs it into a temp project with `JARMANA_SKIP_SETUP=1`, runs `jarmana --version`, and runs `node --check` on every installed `src/*.mjs`. |

## Local Dry Runs

To run `npm run verify` with uncommitted changes in your working tree:

```powershell
$env:VERIFY_ALLOW_DIRTY = '1'
npm run verify
```

## Setting the `NPM_TOKEN` Secret

The `.github/workflows/release.yml` workflow requires an npm automation token stored as a GitHub repository secret:

1. Create an **Automation** access token on [npmjs.com](https://www.npmjs.com/) with publish permission for `jarmana`.
2. In the GitHub repository, open **Settings -> Secrets and variables -> Actions**.
3. Click **New repository secret**, name it `NPM_TOKEN`, and paste the token value.
