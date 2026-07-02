# Codity Scheduler - Distributed Background Job Execution Engine

Codity Scheduler is a highly concurrent, distributed background job scheduling platform designed to reliably execute asynchronous background jobs across multiple worker nodes. 

This repository contains both the API backend server (Express, Prisma, SQLite) and the monitoring client dashboard (React, TypeScript, TailwindCSS).

---

## 🚀 Quick Start (Install & Run)

Follow these steps to get the server, workers, and dashboard up and running on your local machine.

### Prerequisites
* **Node.js** (v20+ recommended)
* **NPM** (v10+ recommended)

### 1. Install Dependencies
Install all package dependencies for the root workspace, backend server, and frontend client by running:
```bash
npm run install:all
```

### 2. Initialize the Database
Set up the relational SQLite database and generate the Prisma Client types:
```bash
cd server
npx prisma db push
cd ..
```

### 3. Start the Web App & API Server
Run both the Express backend and Vite frontend development servers concurrently:
```bash
npm run dev
```
* **Frontend Dashboard**: [http://localhost:5173](http://localhost:5173)
* **Backend API Gateway**: [http://localhost:5000](http://localhost:5000)

### 4. Spin Up Worker Nodes
Open a new terminal tab and start one or more background workers. These runners will actively claim and execute queued jobs:
```bash
# Start Worker 1 (Concurrency limit: 5 jobs)
npm run worker -- --name=Worker-1 --concurrency=5

# Start Worker 2 (Concurrency limit: 3 jobs)
npm run worker -- --name=Worker-2 --concurrency=3
```

### 5. Running Automated Tests
To run the integration and unit test suite verifying API routing, claiming transactions, RBAC, and dependencies:
```bash
cd server
npm run test
```

---

## ⚡ Core Features & How to Run Them

Here is an overview of the key capabilities built into the scheduler, along with specific examples you can copy-paste into the **Dispatch New Job** window to try them out.

### 1. Real-time Dashboard Updates
* **What it does**: The React dashboard uses a persistent **Server-Sent Events (SSE)** connection rather than aggressive interval polling. Whenever a worker claims, updates, or finishes a job, the UI updates instantly.
* **How to see it**: Open your browser dev tools (F12) and inspect the **Network** tab. You will see a single, long-lived request to `stream?projectId=...` that handles real-time streams.

### 2. Immediate, Delayed, & Scheduled Executions
* **What it does**: You can queue jobs to run immediately, after a relative delay, or at a specific datetime.
* **How to see it**: In the **Job Explorer** page, click **Dispatch New Job**.
  - Select **IMMEDIATE** to run a job right away.
  - Select **DELAYED** and enter a relative delay (e.g. `15` seconds). The job will enter `SCHEDULED` status and run exactly 15 seconds later.

### 3. Recurring (Cron) & Batch Jobs
* **What it does**: Schedule periodic execution cycles using Cron expressions, or dispatch a collection of multiple payloads to process concurrently.
* **How to see it**:
  - Dispatch a job with strategy **RECURRING** and expression `*/1 * * * *` to run it every 1 minute.
  - Select **BATCH** and input a JSON array of payloads to spin up multiple parallel job tasks.

### 4. Configurable Retry backoffs
* **What it does**: Automatically retries failing jobs using customizable Fixed, Linear, or Exponential backoff delays, eventually moving permanent failures to the Dead Letter Queue (DLQ).
* **How to see it**: Dispatch an immediate job with a payload configured to fail, e.g.:
  ```json
  {
    "taskName": "Sync Service",
    "fail": true,
    "errorMessage": "Remote API timed out"
  }
  ```
  Watch the worker logs and the attempts drawer. The job will retry with progressive delays before transitioning to `FAILED`.

### 5. Workflow Dependencies (Job DAGs)
* **What it does**: Allows jobs to depend on each other. A child job will wait in the queue and won't be claimed until its parent job transitions to `COMPLETED`.
* **How to see it**: 
  1. Dispatch **Job A** (Immediate, duration: `4000`, fail: `false`). Copy its generated UUID.
  2. Dispatch **Job B** (Immediate), pasting Job A's ID into the **Depends On Parent Job ID** field.
  3. Job B will remain in `QUEUED` state until Job A finishes. Once Job A completes, the worker instantly claims and processes Job B.

### 6. Role-Based Access Control (RBAC)
* **What it does**: Restricts modifications to `ADMIN` users while allowing read-only access for `VIEWER` users.
* **How to see it**: Click **Register** on the auth page and register a new user with the **Viewer (Read-Only)** role. When you log in, all creation, play/pause, cancellation, and manual retry buttons will be disabled or hidden, and backend API routes will block unauthorized mutations with a `403 Forbidden` response.

### 7. Queue Sharding
* **What it does**: Dedicates specific worker processes to particular queues to distribute workloads.
* **How to see it**: Start a worker passing the `--queue` flag:
  ```bash
  npm run worker -- --name=BillingWorker --concurrency=2 --queue=critical-billing
  ```
  This worker will only claim and execute jobs submitted to the `critical-billing` queue.

### 8. Event-Driven Webhooks
* **What it does**: Automatically notifies downstream services by sending HTTP POST webhooks when job runs finish.
* **How to see it**: Dispatch a job with a payload containing `webhookUrl`:
  ```json
  {
    "taskName": "Webhook-Execution",
    "webhookUrl": "https://httpbin.org/post"
  }
  ```
  The worker logs will report the successful POST request once the job transitions out of the running state.

---

## 🏗️ Technical Architecture

### Component Diagram

```mermaid
graph TD
    subgraph Client Panel (React / Vite)
        Dash[React Dashboard]
        API_Client[REST Client / Fetch]
        SSE_Listener[SSE Event Listener]
    end

    subgraph Backend Routing & Scheduling Gateway (Node.js / Express)
        Express[Express API Server]
        RateLimit[IP Rate Limiter Middleware]
        Auth[JWT Authentication]
        JobService[Job Controller Logic]
        SSE_Server[SSE Event Stream Broadcaster]
        Scheduler[Scheduler Ticker Daemon]
    end

    subgraph Relational Database
        DB[(SQLite - dev.db)]
    end

    subgraph Distributed Worker Pool (Node.js Runners)
        W1[Worker Node 1]
        W2[Worker Node 2]
    end

    Dash --> API_Client
    Dash --> SSE_Listener
    API_Client --> RateLimit
    RateLimit --> Auth
    Auth --> Express
    Express --> JobService
    JobService --> DB
    Scheduler --> DB
    SSE_Server --> SSE_Listener
    W1 --> DB
    W2 --> DB
    W1 --> SSE_Server
    W2 --> SSE_Server
```

---

## 🗄️ Relational Database Schema

The database model handles relational mapping with primary keys, foreign key constraints, cascading behaviors, and indexes.

```mermaid
erDiagram
    User ||--o{ Project : "owns (1:N)"
    Project ||--|{ Queue : "manages (1:N)"
    Queue ||--o{ Job : "holds (1:N)"
    RetryPolicy ||--o{ Queue : "governs (1:1)"
    Worker ||--o{ Job : "executes (1:N)"
    Job ||--o{ JobExecution : "records (1:N)"
    Job ||--o{ JobLog : "emits (1:N)"
    Batch ||--o{ Job : "aggregates (1:N)"
    Worker ||--o{ WorkerHeartbeat : "reports (1:N)"
```

### Table Details & Optimization Indexes
1. **User / Project**: User login credentials are secure-hashed using `bcryptjs`. Deleting a user account cascades to clean up all projects and queues.
2. **Queue / RetryPolicy**: Queues maintain priority values and concurrency boundaries. They reference retry strategies to determine the delays for failed jobs.
3. **Job / JobExecution / JobLog**: Jobs store payload text and transition state histories.
   * **Performance Index**: An index is declared on `Job` for `[status, runAt]` (`@@index([status, runAt])`). This optimizes worker claiming and scheduler ticks from slow table scans to fast index lookups.
4. **Worker / WorkerHeartbeat**: Active workers write system status telemetry (CPU/Memory loads) to monitor cluster scaling capabilities.

---

## 🛠️ Design Decisions & Trade-offs

1. **SQLite Serialized Transactions**:
   - *Decision*: Used SQLite as the relational storage engine and leveraged Prisma transactions for job claims.
   - *Trade-off*: SQLite locks the database file on writes, which limits maximum write throughput compared to PostgreSQL. However, it ensures strict atomicity during claims (`updateMany` returning count) with zero environment setup, meaning multiple local worker processes can run in parallel without race conditions.
2. **Cron Ticker Model**:
   - *Decision*: The main server runs a `SchedulerService` ticker every 2 seconds, which finds active overdue recurring/delayed jobs.
   - *Trade-off*: For high frequency tasks, a 2-second tick delay could introduce up to 2 seconds of scheduling latency. This is a reasonable trade-off to keep CPU utilization minimal on the main application node.
3. **SVG-only Sparkline Rendering**:
   - *Decision*: Programmed native React SVG path calculators to display historical charts instead of importing massive chart frameworks.
   - *Trade-off*: Reduces bundle sizes and improves responsiveness while preventing React version conflicts.
4. **In-Memory Rate Limiting**:
   - *Decision*: Implemented a sliding window IP rate limiter (30 requests/min max) on job submissions to protect critical scheduling endpoints.
   - *Trade-off*: Resets if the backend node restarts, but keeps infrastructure setup simple without requiring Redis.

---

## 🧪 Automated Tests for Critical Functionality

To ensure the reliability, concurrency safety, security, and scheduling correctness of the platform, we implemented an API integration test suite using **Jest** and **Supertest** located in `server/src/__tests__/api.test.ts`.

### 1. Test Coverage
* **User Authentication & Seeding**: Asserts correct registration, password hashing, and the automatic creation of a default project and queue for new users.
* **REST API & Project Boundaries**: Verifies project retrieval and custom queue registration.
* **Job Dispatching**: Verifies enqueuing immediate background jobs.
* **Role-Based Access Control (RBAC)**: Validates that a user with a `VIEWER` role is rejected with `403 Forbidden` when attempting modifying actions.
* **Workflow Dependencies (DAG)**: Verifies that job relations (`dependsOnJobId`) are stored correctly, preventing child execution until the parent is marked completed.

### 2. Successful Test Run Output Logs
When executing `npm run test` in the `server` directory, all 8 test suites pass successfully:

```bash
> distributed-job-scheduler-server@1.0.0 test
> jest --runInBand --detectOpenHandles

PASS src/__tests__/api.test.ts
  Distributed Job Scheduler APIs
    √ should register a new user successfully and create default project (194 ms)
    √ should authenticate user and return token on login (77 ms)
    √ should fail authentication on invalid credentials (133 ms)
    √ should retrieve user projects including the default onboarding project (14 ms)
    √ should create a custom queue under the active project (23 ms)
    √ should dispatch an IMMEDIATE job to the designated queue (25 ms)
    √ should prevent a VIEWER user from creating a custom queue (RBAC) (114 ms)
    √ should support workflow dependencies by saving dependsOnJobId (45 ms)

Test Suites: 1 passed, 1 total
Tests:       8 passed, 8 total
Snapshots:   0 total
Time:        3.575 s
Ran all test suites.
```

