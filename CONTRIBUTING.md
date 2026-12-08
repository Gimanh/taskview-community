## Repository structure (monorepo)

TaskView is a pnpm monorepo. Key packages/modules:

- `api/` — Node.js backend (HTTP API, auth, business logic, database migrations)
- `web/` — Web client (UI) & Mobile client (Capacitor-based)
- `taskview-packages/` — Shared libraries: `taskview-db-schemas` (database schemas), `taskview-api` (API client and shared types), `taskview-mcp` (MCP server)

### Where to put changes
- API endpoints / permissions / data rules → `api/`
- UI / interaction / screens → `web/`
- Cross-cutting types & utilities → `taskview-packages/`

If you are unsure where a change belongs, open an issue first or ask in the PR.


## Local development

These steps run TaskView from source for development. For a production install use the Docker images, see the [installation guide](https://taskview.tech/docs/getting-started/installation).

### Prerequisites

- [Node.js](https://nodejs.org/) 24 (the version the project is developed with)
- [pnpm](https://pnpm.io/installation) 10 or newer. The exact version is pinned in `package.json` (`packageManager`); pnpm and Corepack switch to it automatically
- [Bun](https://bun.sh/) — the API dev server and the migration script run on Bun
- [Docker](https://docs.docker.com/get-docker/) — needed for the API specs; also the easiest way to run PostgreSQL
- PostgreSQL (the project is developed and tested with version 17), installed locally or started in Docker:

```sh
docker run -d --name taskview-dev-db -e POSTGRES_PASSWORD=devpass -p 5432:5432 postgres:17
```

### 1. Install dependencies and build the shared packages

From the repository root:

```sh
pnpm install
pnpm build:packages
```

`pnpm build:packages` builds the shared packages (`taskview-db-schemas`, `taskview-api`, `capacitor-widget-bridge`). The API and the web app import them, so neither works without this step. Run it again whenever you change something in `taskview-packages/`.

### 2. Create the database

Create an empty database. The name must match `DB_NAME` in the next step:

```sh
createdb -h localhost -U postgres tv_3_dev_db
# or, with the Docker container from above:
docker exec taskview-dev-db psql -U postgres -c "CREATE DATABASE tv_3_dev_db"
```

### 3. Configure the API

```sh
cp api/.env.example api/.env
```

Edit `api/.env`. The values that matter for a first start:

| Variable | What to set |
|---|---|
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Your PostgreSQL connection. With the Docker command above: user `postgres`, password `devpass` |
| `JWT_SIGN` | Any long random string |
| `INITIAL_USER_PASSWORD` | Uncomment and set a password (6 to 128 characters) for the first account |
| `CORS_ALLOWED_ORIGINS` | Keep `http://localhost:5174`, the address of the web dev server |

Everything else in the file (SMTP, integrations, file storage, real-time) is optional and can stay as it is.

### 4. Create the tables and the first account

```sh
pnpm db:create
```

This creates the database structure, applies all migrations and creates the account `user` with the password from `INITIAL_USER_PASSWORD`. Run it once, on an empty database: on a database that already has the tables it stops with a duplicate key error and changes nothing.

The command and the API print a `DeprecationWarning` from `pg` with a stack trace when they start. It is harmless.

After pulling changes that contain new migrations, apply them with:

```sh
pnpm db:migrate
```

### 5. Start the API

```sh
pnpm dev:api
```

The API listens on `http://localhost:1401` and restarts when a source file changes. It does not watch `api/.env`: after editing it, stop the API and start it again.

### 6. Start the web application

In a second terminal:

```sh
pnpm dev:webapp
```

Open `http://localhost:5174`, switch the sign-in form to the **Password** tab and sign in with the login `user` and the password you set in `INITIAL_USER_PASSWORD`. The account's email is `test@mail.dest`.

On the first sign-in a welcome tour opens, and a notice reminds you that the account still uses its initial password. Both can be closed.

### Troubleshooting

- **`Cannot find package 'taskview-db-schemas'`** when starting the API — run `pnpm build:packages`.
- **Sign-in shows "Login failed" and the browser console reports a CORS error** — the address in the browser is not listed in `CORS_ALLOWED_ORIGINS`. The API answers requests from such an address with 403 and writes nothing to its log. Add the address (for example `http://127.0.0.1:5174`) to `CORS_ALLOWED_ORIGINS` and restart the API.
- **The web dev server says `Port 5174 is in use, trying another one...`** — it then runs on another port, which is not in `CORS_ALLOWED_ORIGINS`. Free port 5174 or add the address it printed to `CORS_ALLOWED_ORIGINS` and restart the API.
- **`Failed to resolve entry for package "capacitor-widget-bridge"`** in the web dev server — run `pnpm build:packages`.
- **`relation "app.version" does not exist`** from `pnpm db:migrate` — the database is empty; run `pnpm db:create` first.
- **The first account was not created** — `INITIAL_USER_PASSWORD` was empty when `pnpm db:create` ran. Drop the database, create it again and repeat step 4.

### Tests and checks

```sh
cd api && npx vitest run     # API specs; needs Docker, starts its own PostgreSQL (port 15433) and Redis (port 6380)
cd api && pnpm lint          # Biome; passes with exit code 0, existing warnings are printed
cd web && pnpm lint          # ESLint
cd web && pnpm typecheck     # vue-tsc; start `pnpm dev:webapp` once before the first run
```

`pnpm typecheck` in `web` relies on `auto-imports.d.ts` and `components.d.ts`, which Vite generates when the dev server starts. In a fresh clone they do not exist yet, and the check reports `Cannot find name 'useToast'` and similar errors until the dev server has been started once.

The API specs never touch your development database. The first run builds the migrations into a Docker image, so it takes a few minutes; later runs only check that the database answers. The specs that store files in S3 also expect SeaweedFS, see `api/dev-containers-test/README.md`. Environment variables of the specs can be overridden on your machine in `api/conf.private.json` (gitignored), a JSON object of variable names and values.


## Development workflow

### Before you start
- For non-trivial changes, please open an issue first (or comment on an existing one) to align on approach.
- One PR should ideally solve one problem (feature OR fix OR refactor).

### Branch naming
Use a short prefix:
- `feat/<short-description>`
- `fix/<short-description>`
- `chore/<short-description>`
- `refactor/<short-description>`
- `docs/<short-description>`

### Commits
Write clear commit messages. If you use Conventional Commits, prefer:
- `feat: ...`
- `fix: ...`
- `chore: ...`
- `refactor: ...`
- `docs: ...`

### Pull requests
- Keep PRs focused and reviewable.
- Include a clear description: **what**, **why**, **how tested**.
- UI changes should include screenshots or a short screen recording.
- If your change affects API contracts/types, update shared types (and client usage) accordingly.

### PR checklist
- [ ] Tests pass locally / CI passes
- [ ] Lint/format passes
- [ ] No secrets added (tokens, keys, `.env`, private URLs)
- [ ] Docs updated (if behavior changed)
- [ ] CLA signed (first-time contributors)

## Security

Please do not report security vulnerabilities via public GitHub issues.

### How to report
Send a private report with:
- affected component (api/web/mobile)
- steps to reproduce / proof of concept
- impact assessment (what an attacker can do)
- versions/commit hash (if applicable)

**Contact:**
- Use: `support@taskview.tech` and prefix the subject with `[SECURITY]`.

We will acknowledge receipt and work on a fix. After a fix is available, we can coordinate a responsible public disclosure.


## Legal: Contributor License Agreement (CLA)

To protect the long-term sustainability of TaskView, we require a Contributor License Agreement (CLA) for **all** contributions.

The CLA is a single document covering both individuals and companies:
- `CLA/CLA.md`

### Why we require a CLA (plain English)
You keep ownership of your contribution, but you grant TaskView the rights to use, modify, distribute, sublicense, and relicense
your contribution (including under commercial/proprietary terms). This allows TaskView to offer commercial licenses and evolve
licensing in the future without asking contributors for additional permission.

### How to sign
We use a GitHub-based CLA check on pull requests.

When you open your first pull request, a bot will ask you to sign the CLA.
Signing is tied to your GitHub account, and your GitHub username is recorded as part of the signature.

If you are contributing on behalf of a company, sign the same CLA and select the **Corporate (Company)** option in the signature
block. Be sure you are authorized to sign for your company.

### By submitting code you confirm
- You wrote the contribution yourself OR you have the right to submit it.
- Your employer allows you to contribute (if you contribute as part of your job).
- If you include third-party code, you clearly disclose its source and license in the PR.

## Third-party code & dependency licensing

We want to keep TaskView easy to adopt for individuals and companies. Please be careful with third-party code.

### General rules
- Do not copy-paste code from the internet unless the license permits it and you include attribution when required.
- Do not introduce dependencies with unclear or restrictive licensing.
- If your PR adds or updates dependencies, explain **why it is needed** and include a link to the dependency license.

### Allowed licenses (recommended)
Common permissive licenses are typically acceptable, for example:
- MIT, Apache-2.0, BSD-2-Clause / BSD-3-Clause, ISC

### Licenses that require prior discussion
Please open an issue before adding dependencies under licenses like:
- GPL, AGPL, LGPL (copyleft licenses may create adoption/legal friction for users)

### What to include in the PR when adding a dependency
- Dependency name + version
- Purpose (why it’s needed)
- License type
- Any notable risks (bundle size, security, maintenance)

### Questions
If you have questions about the CLA or commercial licensing, contact: support@taskview.tech
