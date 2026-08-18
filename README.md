# RESTLint

[![CI](https://github.com/Dukotah/restlint/actions/workflows/ci.yml/badge.svg)](https://github.com/Dukotah/restlint/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

**Paste your REST endpoint list and instantly get a consistency score plus flagged violations** — verbs in resource names, inconsistent pluralization, mixed casing, deep nesting, and method-action mismatches.

**Live demo: https://dukotah.github.io/restlint/**

Runs entirely in your browser. Nothing is uploaded. The same engine ships as a zero-dependency CLI you can drop into CI.

---

## What it catches

| Rule | Severity | Example it flags |
| --- | --- | --- |
| Verb in resource path | error | `GET /getUsers`, `POST /users/create`, `POST /createOrder` |
| HTTP method / action mismatch | error | `POST /getUser`, `DELETE /search` |
| CRUD-over-query smell | error | `GET /getUserById?id=5` |
| Inconsistent pluralization | warning | `/user/{id}` next to `/users` |
| Inconsistent casing | warning | `/shippingAddresses` in a kebab-case API |
| Uppercase path segment | warning | `/USERS` |
| Excessive nesting depth | warning | `/orgs/{o}/teams/{t}/projects/{p}/tasks` |
| Inconsistent version prefix | warning | `/v1/users` next to `/orders` |
| File extension in path | warning | `/users.json` |
| Inconsistent trailing slash | info | `/users` next to `/orders/` |

Every violation comes with a plain-English reason **and a concrete suggested fix** (the corrected path).

## How it works

1. **Normalize.** Every line is parsed into `{ method, path, segments }`. It tolerates missing methods, query strings, fragments, full URLs, and every common parameter style — `{id}`, `:id`, `<id>`, `<int:id>`, and Next.js `[id]` / `[...slug]` — normalizing them all to `{id}`. Paste an **OpenAPI / Swagger JSON** document and RESTLint extracts the `paths` object automatically.
2. **Detect your convention.** RESTLint finds the *dominant* casing and versioning style across your whole endpoint set, then flags the deviations. Consistency is weighted over any one style choice — it will not force kebab-case on an API that is cleanly lowercase.
3. **Score.** Violations are severity-weighted into a 0–100 score and a letter grade, with a per-rule breakdown.
4. **Report.** In the browser you get an interactive report; from the CLI you get text, JSON, or a Markdown report ready to paste into a pull request.

The core (`src/lint.js`) is a pure, dependency-free ES module with **no DOM access** — the web page and the tests import the exact same code.

## CLI

Zero runtime dependencies. Reads a file or stdin. Exits `1` on any error-severity violation, so it gates a PR.

```bash
# lint a file
npx github:Dukotah/restlint endpoints.txt

# pipe endpoints in
cat endpoints.txt | npx github:Dukotah/restlint

# machine-readable output
npx github:Dukotah/restlint --format json endpoints.txt

# an OpenAPI spec works too
cat openapi.json | npx github:Dukotah/restlint --format markdown
```

Options:

```
--format <text|json|markdown>   Output format (default: text)
--max-depth <n>                 Max resource nesting depth (default: 3)
-h, --help                      Show help
-v, --version                   Show version
```

Input format is one endpoint per line, e.g. `GET /users/{id}/orders`. The method is optional.

## Comparison

RESTLint is a *paste-and-look* naming linter — deliberately small, offline, and opinionated about consistency.

| Tool | Scope | Runs offline / no account | Naming-consistency focus | Paste-and-go UI |
| --- | --- | --- | --- | --- |
| **RESTLint** | Endpoint naming conventions | Yes (browser + CLI, zero deps) | Yes — this is the whole product | Yes |
| [Spectral](https://github.com/stoplightio/spectral) | Full OpenAPI/AsyncAPI style ruleset | Yes (CLI) | Partial (via custom rules you author) | No — needs a spec file + ruleset |
| [openapi-lint (Redocly/Speccy)](https://redocly.com/docs/cli/) | OpenAPI validity + governance | Yes (CLI) | Partial | No |
| API style guides (Zalando, Google AIP) | Human documents | n/a | Yes (as prose) | No — not a tool |

If you already run Spectral in CI, RESTLint does not replace it — it is the fast, no-setup check you reach for while *designing* routes, before there is a spec to lint. If you don't run anything, it is the lowest-friction way to catch the common naming smells.

## Limitations (honest)

- **Heuristic, not semantic.** RESTLint reasons about strings, not your domain. Pluralization uses lightweight English rules (it knows `categories → category`, `status` is not a plural, but it will not know every irregular or non-English noun). A flagged item is a *smell*, not a verdict.
- **Verb detection is a wordlist.** A resource legitimately named after a word that is also a verb (rare) could be flagged; conversely a very unusual action word might slip through.
- **It reads paths, not behavior.** It cannot know that a `POST` is idempotent or that a `GET` has side effects — it only sees the URL and method.
- **Consistency is inferred from what you paste.** Feed it your whole endpoint list for the dominant-style detection to be accurate; a single line has no "dominant style" to compare against.

None of the rules require a network call, an account, or an API key.

## Local development

```bash
git clone https://github.com/Dukotah/restlint.git
cd restlint

# run the test suite (Node 18+)
node --test

# open the web app — it is a static site, any file server works
python3 -m http.server 8080     # then visit http://localhost:8080
```

There is no build step and there are no dependencies to install. `src/lint.js` is the engine; `src/app.js` is the browser glue; `bin/restlint.mjs` is the CLI. All three import the same core.

## License

MIT © 2026 Dukotah.

---

MIT · Built in the open · Part of the [Dukotah toolkit](https://github.com/Dukotah).
