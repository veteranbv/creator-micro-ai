# Contributing

Start with a small change and a reproducible test. Check actual app labels or documented shortcuts rather than guessing. Do not change the workflow merely to make a test pass.

Run `bash scripts/test.sh`. Linux covers profile, bridge, privacy and review-policy checks. macOS additionally compiles the helper and runs synthetic accessibility-selection and shortcut-construction tests. These tests do not post keyboard events or inspect open conversations.

Hardware and app versions are part of compatibility. For an action-routing change, complete the matrix in docs/verification.md. Never use destructive commands as approval test fixtures; asking permission to list a disposable test directory is sufficient.

Use `codex/` for development branches. All PRs must pass `quality` and the repository review gate. The repository owner controls the exact-head Codex review request; external PRs never receive credentials.

The review gate is a short check that never waits for a model. It passes only when the owner's `@codex review` request names the exact current head commit, Codex has recorded a completed code review of that commit with its receipt, and every review thread is resolved. Security review is advisory, but its unresolved findings block. Marking a draft ready, reopening, force-pushing or changing the base starts a new review generation, so earlier review evidence no longer counts. Commits, titles and descriptions must not carry AI attribution lines, and commits must come from a person's identity rather than an app or bot account (Dependabot excepted); the gate rejects both. The gate runs only base-branch code with a read-only token and never checks out PR code. Fix findings on the same PR, resolve their threads and request a new review when the head changes.

Do not submit screenshots of private conversations, production credentials, local preference exports, diagnostic recordings or device backups. See PRIVACY.md and SECURITY.md.

Put a space after `//` in source comments, including `// TODO:` and `// MARK:`.

Publication behavior lives in `scripts/publication_check.py`. `tests/test_publication.py` is the spec. Do not copy the scanner into this guide. A passing scan is not proof that all private data has been detected. Review the content before publication.

Keep unrelated projects and private conversation context out of documentation, tests and PR descriptions. Use synthetic examples and a GitHub no-reply email. Run `python3 scripts/publication_check.py --all-history` before pushing. Rebase merging preserves the checked author identity; verify main's metadata after merge.
