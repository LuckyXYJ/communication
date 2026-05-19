# Repository Guidelines

## Project Structure & Module Organization

This repository is currently a minimal workspace with no committed source tree. As the project grows, keep production code under `src/`, tests under `tests/` or beside the code as `*.test.*`, and static assets under `assets/` or `public/` depending on the runtime. Keep generated output out of version control by placing builds in `dist/`, `build/`, or another ignored directory.

Recommended layout:

```text
src/        Application source code
tests/      Integration or end-to-end tests
assets/     Static images, fixtures, or sample data
docs/       Longer design notes and operational documentation
```

## Build, Test, and Development Commands

No build system is present yet. When adding one, document commands in the root README and keep them runnable from the repository root.

Use conventional script names where possible:

```sh
npm run dev      # Start a local development server
npm test         # Run the full test suite
npm run lint     # Run static analysis
npm run build    # Produce production artifacts
```

If a different toolchain is used, such as `make`, `cargo`, `go`, or `xcodebuild`, provide equivalent commands and avoid requiring hidden local setup.

## Coding Style & Naming Conventions

Follow the formatter and linter configured in the repository once they exist. Until then, prefer consistent indentation, descriptive names, and small modules with clear responsibilities. Use lowercase, hyphenated names for general files and directories, for example `event-stream-client.ts` or `connection-tests/`. Match language conventions for symbols, such as `camelCase` for JavaScript variables, `PascalCase` for classes and React components, and `snake_case` for Python functions.

## Testing Guidelines

Add tests with any new behavior. Place unit tests close to the code they cover or under `tests/` for broader workflows. Use names that describe behavior, such as `reconnects-after-timeout.test.ts` or `test_reconnects_after_timeout.py`. Keep tests deterministic and avoid relying on external services unless they are explicitly marked as integration tests.

## Commit & Pull Request Guidelines

This directory has no Git history, so no project-specific commit convention is available. Use short, imperative commit messages such as `Add SSE reconnect handling` or `Document local setup`. Pull requests should include a concise summary, test results, linked issues when applicable, and screenshots or logs for user-visible changes.

## Security & Configuration Tips

Do not commit secrets, tokens, certificates, or machine-specific configuration. Store local settings in ignored environment files such as `.env.local`, and document required variables with safe placeholders in `.env.example`.
