# scratch/ — manual developer scripts (not a test suite)

These are one-off scripts a developer can run by hand (`pnpm tsx scratch/<file>.ts`) against a
**local** database to poke at a flow. They are **not** automated tests: CI does not run them, they
may write data, and some expect seeded users. The automated suites live in `tests/` (`pnpm test`).

Never run them against a shared, staging or production database. Never import them from app code.
