# Durable Workflow Orchestrator

A self-hostable distributed workflow engine for durable DAG execution. This project uses a PostgreSQL-backed queue with Go workers and a Go orchestration API, fronted by a Node.js/TypeScript API and a React dashboard. It runs on your computer with Docker Compose and is structured so the same containers can later run on a small AWS EC2 host.

## Stack

- **Workflow engine and workers:** Go 1.27, PostgreSQL 16, `pgx`
- **Public API, registration, and project access:** Node.js 22, TypeScript, Express, JWT, bcrypt, Prisma
- **Dashboard:** React, TypeScript, Vite, Tailwind CSS, Nginx
- **Local and single-host deployment:** Docker Compose
- **CI:** GitHub Actions
- **Observability:** JSON structured logs, `/health` endpoints, workflow event history, and the dashboard's workflow/worker views

There is no Redis or separate broker. PostgreSQL stores workflows, tasks, dependencies, worker leases, fencing generations, and append-only execution events. Existing job-queue screens remain available and use their included Node worker; the new DAG workflow screen uses the Go engine and Go workers.

## Start locally

Requirements: Docker Desktop with Docker Compose. No AWS account or cloud services are needed for local development.

```powershell
npm run compose:up
```

Or, to copy the configuration and start directly:

```powershell
Copy-Item .env.example .env
# Edit .env and set unique local values for POSTGRES_PASSWORD and JWT_SECRET.
docker compose up --build --scale worker=2
```

Open `http://localhost:5173`, register a local account, and select the default project. The dashboard, API, PostgreSQL database, Go workflow engine, two Go workers, and the compatibility job worker start together. The first build downloads the open-source base images and Go modules, so it needs an internet connection; running the stack locally does not create an AWS bill.

To stop the services, press `Ctrl+C` or run `npm run compose:down`. Data is stored in the `postgres_data` named volume and remains after stopping. To delete all local database contents as well, run `docker compose down -v`.

## Try a workflow

Open **Workflows** and submit the example DAG. `Prepare order` and `Check inventory` can run in parallel; `Ship order` waits for both. The page displays task attempts, current state, errors, and the execution event timeline. The example uses built-in handlers:

- `echo` returns its JSON input.
- `sleep` waits for `input.seconds` (maximum one hour).
- `http_get` fetches `input.url` and returns the response. Use trusted endpoints only; the worker makes outbound network requests.

An API submission can also be made with a bearer token and an idempotency key:

```json
{
  "projectId": "YOUR_PROJECT_ID",
  "name": "Order processing",
  "tasks": [
    { "id": "payment", "name": "Process payment", "type": "echo", "input": { "orderId": "order-1" }, "dependsOn": [], "maxAttempts": 3 },
    { "id": "inventory", "name": "Check inventory", "type": "sleep", "input": { "seconds": 1 }, "dependsOn": [], "maxAttempts": 3 },
    { "id": "ship", "name": "Ship order", "type": "echo", "input": { "orderId": "order-1" }, "dependsOn": ["payment", "inventory"], "maxAttempts": 3 }
  ]
}
```

Send this to `POST /api/workflows` with `Idempotency-Key: a-stable-client-generated-key`. Reusing that key with the same definition returns the existing workflow; reusing it with a different definition returns `409 Conflict`.

## API routes

Public routes are served by Node/Express. The Go engine's `/internal/*` routes are only reachable on the private Compose network.

- `POST /api/workflows` — submit a DAG (admin)
- `GET /api/workflows?projectId=...` — list workflows in an owned project
- `GET /api/workflows/:id` — workflow and task states
- `GET /api/workflows/:id/events` — execution history
- `POST /api/workflows/:id/cancel` — cancel pending work (admin)
- `GET /api/workers` — legacy worker list; workflow workers are shown on the dashboard from the engine
- `GET /health` — API health

Workflow submission validates unique task IDs, dependency references, retry limits, and cycles before committing the full DAG in one PostgreSQL transaction. Workers claim tasks with `FOR UPDATE SKIP LOCKED`. Each claim increments a fencing token and has a renewable lease. Completion and failure requests must match the active worker and fencing token. Expired leases are recovered and retried with exponential delay. A permanently failed prerequisite blocks its descendants.

Execution is at least once. If a worker performs an external side effect and then crashes before recording completion, a retry may repeat it. Pass stable idempotency keys to external services when those handlers are added. Database fencing protects workflow state; it cannot undo an external side effect.

## Run checks

With Docker Compose running:

```powershell
npm ci --prefix server
npm ci --prefix client
npm run prisma:generate --prefix server
npm run prisma:deploy --prefix server
npm test --prefix server
npm run build --prefix server
npm run build --prefix client
```

Go checks:

```powershell
cd engine
go test ./...
go build ./...
```

GitHub Actions runs Go tests/build, API tests/build, and dashboard build against a temporary PostgreSQL service on pushes and pull requests.

## Configuration and deployment

Copy `.env.example` to `.env`. The Compose defaults are for local development only. Set a strong `JWT_SECRET` and a unique PostgreSQL password before starting. Do not commit `.env` or expose PostgreSQL or the Go internal port to the public internet.

For later AWS deployment, this Compose stack can run on one EC2 instance without managed Redis, Kubernetes, or a managed database. Keep PostgreSQL and the engine on the private Docker network, put HTTPS in front of the dashboard, persist and back up the PostgreSQL volume, and verify account-specific EC2, disk, IPv4, and data-transfer charges before launch. A single-host install is a demo deployment and is not highly available.

## Current scope limits

No conditional branching, workflow replay/versioning, saga compensation, scheduled workflows, multi-region HA, or production-grade arbitrary user code execution. The engine accepts only the registered `echo`, `sleep`, and `http_get` handlers. Long-running handlers must respect cancellation. Public AWS resources have not been created.
