// Test setup: keep tests hermetic against ambient patchling configuration.
//
// Patchling is configured entirely through `PATCHLING_*` environment
// variables (with `GPTDIFF_*` legacy aliases), so a value present on the
// host — for example a CI secret exported under the legacy name — must not
// leak into tests that assume a variable is unset. Tests that need a
// variable set it explicitly. This mirrors the autouse scrub fixture in
// patchling-py's tests/conftest.py.
//
// Loaded via `node --import` (see the `test` script in package.json) so it
// runs in every test-runner child process before the test file itself.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('PATCHLING_') || name.startsWith('GPTDIFF_')) {
    delete process.env[name];
  }
}
