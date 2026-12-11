# Version changes

## v1 (2026-12-11)

First release. It is loaded by `server/ops/lie-model.ts` (`lie()`).

## Making v2

1. Copy `lie-package.v1.json` to `lie-package.v2.json`, edit it, and bump `version` and `released`.
2. Point `lie()` at v2. Keep v1 in the folder.
3. Run `tests/ops/lie-model.test.ts` and `tests/ops/lie.test.ts`.
4. Add a line here describing what changed and why.

Existing runs, findings and pitch versions keep the version they were produced with.
