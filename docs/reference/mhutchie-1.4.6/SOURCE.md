# mhutchie/vscode-git-graph v1.4.6 — reference source record

This directory contains the unmodified upstream working tree of the MIT-licensed
reference release (excluding `.git`) for study/adaptation. Keep `LICENSE` and this
record together with any adapted code.

## Exact source identity

| Field | Value |
| --- | --- |
| Upstream repository | https://github.com/mhutchie/vscode-git-graph |
| Upstream tag | `v1.4.6` (lightweight tag; `git cat-file -t v1.4.6` = `commit`) |
| Tag URL | https://github.com/mhutchie/vscode-git-graph/releases/tag/v1.4.6 |
| Commit | `e56379d616f8b0b8ee075497948131c31639f6b1` |
| Commit URL | https://github.com/mhutchie/vscode-git-graph/commit/e56379d616f8b0b8ee075497948131c31639f6b1 |
| Commit subject / date | `Release 1.4.6 package & documentation changes` — 2019-04-30 21:23:13 +1000 |
| Commit author | Michael Hutchison `<mhutchie@16right.com>` |
| Tree SHA | `d118fee883d85175468bf7b65567981a8ebc7e05` |
| `package.json` version | `1.4.6` (SHA-256 `522669db0e3ffdf19f3def6aec2b5539d0364100277f0b9a40c18b599c82abec`) |
| Download method | `git clone --depth 1 --branch v1.4.6 https://github.com/mhutchie/vscode-git-graph.git`, then copied the working tree without `.git` |
| Network note | Direct connection to github.com timed out; the clone was retried in the same command with `HTTP_PROXY`/`HTTPS_PROXY=http://127.0.0.1:10808`. Proxy env was not persisted. |
| Files | 44 upstream files (manifest below) |
| Manifest | `UPSTREAM-MANIFEST.sha256` (upstream files only, excludes this file and the manifest itself) |
| Manifest SHA-256 | `240c13060bebbd08d8ee1d1a582245efe367e95661129a9d337c15250ae884fb` |
| `git archive --format=tar v1.4.6` SHA-256 | `6429465f80befb00ccdc4342977d56902b7f985732fb9fefb428d9a72ac2dd18` (788,480 bytes) |

## License

- License: **MIT** (`LICENSE` included verbatim in this directory; SHA-256
  `a5ea16b013815fafba4abcb5270342f40d2483e2b3137b3a44d940524ad2746b`, 1,093 bytes).
- Copyright: `Copyright (c) 2019-present, mhutchie` (author Michael Hutchison).
- Obligation: the copyright notice and MIT permission notice must be included in all
  copies or substantial portions of the Software.

## Version / license boundary

- `v1.4.6` is the **last stable MIT release** of this extension.
- The intermediate `v1.4.7-beta.0` tag still carries the identical MIT `LICENSE`
  (same SHA-256 `a5ea16b0…`).
- Stable `v1.5.0` (commit `4166cf903611b2363df2add9db10cc9ea17ccc90`, tag URL
  https://github.com/mhutchie/vscode-git-graph/releases/tag/v1.5.0) changed the license:
  `LICENSE` SHA-256 `ed5af0ab5824886d5a5e9cf0f113a2a916eecc4ee5454b2f3064808c03fe3e7b`
  and `package.json` `"license": "SEE LICENSE IN 'LICENSE'"`. Its text states
  "Permission is NOT GRANTED to publish, distribute, sublicense, and/or sell derivative
  works of the Software." **Do not copy or adapt code from v1.5.0 or later** (including
  v1.30.0) into this plugin.

## Attribution plan for adapted code

- Keep this directory and `LICENSE` in the repository.
- Add a per-file header notice to any adapted file, for example:
  `Adapted from mhutchie/vscode-git-graph v1.4.6 (MIT), commit e56379d616f8b0b8ee075497948131c31639f6b1.`
- Add a `THIRD_PARTY_NOTICES` section to the plugin documentation listing the upstream
  project, version, commit, MIT license, and the files adapted.
- Keep the plugin's own MIT/third-party notices consistent before any public use.
