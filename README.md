# HookForge — Production-Grade Distributed Webhook Delivery & Developer Infrastructure Platform

> **Backend Engineering Capstone Project**  
> **Author:** **Trijal Garg**  
> **Roll Number:** **2501010072**  

HookForge is a production-inspired, distributed webhook delivery and developer infrastructure platform modeled after **Stripe Webhooks** and **Svix**. It provides authenticated event ingestion, transactional outbox publishing, asynchronous delivery workers, **HMAC-SHA256** cryptographic signing with replay protection, exponential backoff retries with jitter and `Retry-After` support, a **distributed Circuit Breaker** (`CLOSED` / `OPEN` / `HALF_OPEN`), a persistent **Dead Letter Queue (DLQ)** with safe replay semantics, real-time analytics, and a **Retrieval-Augmented Generation (RAG)** AI troubleshooting assistant.

---

## Table of Contents

1. [Project Highlights & Versatility](#project-highlights--versatility)
2. [System Architecture](#system-architecture)
3. [Core Architecture & Engineering Matrix](#core-architecture--engineering-matrix)
4. [Database Design (12 Collections + RAG Store)](#database-design-12-collections--rag-store)
5. [Project Structure](#project-structure)
6. [Quick Start (Local Demo Mode & Full Distributed Mode)](#quick-start-local-demo-mode--full-distributed-mode)
7. [Live Postman Demo Guide (Step-by-Step)](#live-postman-demo-guide-step-by-step)
8. [REST API Reference](#rest-api-reference)
9. [Webhook Security & Signature Verification](#webhook-security--signature-verification)
10. [Testing & Verification](#testing--verification)
11. [Deployment & Infrastructure](#deployment--infrastructure)

---

## Project Highlights & Versatility

HookForge is engineered with **dual-driver versatility** so it runs seamlessly both in **full distributed infrastructure mode** and in **zero-setup classroom/Postman demo mode**:

| Capability | Distributed / Production Mode | Local / Classroom Demo Mode (`auto` / `local`) |
| :--- | :--- | :--- |
| **Database** | MongoDB Replica Set (`rs0`) via Mongoose ODM + ACID transactions | Atomic persistent JSON-file transactional store (`backend/data/hookforge-db.json`) |
| **Queue & Retries** | Redis + BullMQ delayed jobs + standalone Worker & Outbox processes | Persistent Outbox Publisher + In-process BullMQ-compatible delayed scheduler |
| **Circuit Breaker** | Redis atomic state machine synchronized across workers | Shared atomic state engine (`CLOSED` -> `OPEN` -> `HALF_OPEN`) |
| **AI Assistant (RAG)** | Gemini API / OpenAI API + Vector Search | Gemini/OpenAI API OR built-in local TF-IDF cosine-similarity RAG over docs & live DB logs |
| **Webhook Receiver** | Any external HTTPS endpoint | Built-in `examples/test-receiver.js` simulating `200`, `400`, `429`, `500`, `slow`, `drop` + HMAC verify |

Additional versatility features built into the backend:
- **Idempotency Keys**: Prevent duplicate event ingestion on client retries (`Idempotency-Key` header or body `idempotencyKey`).
- **Dual Auth Planes**: JWT Bearer tokens (with token revocation/logout support and RBAC) for the control plane, and hashed `hf_live_...` API keys (`SHA-256` + pepper) for high-throughput event ingestion.
- **Secret Rotation with Grace Window**: Rotate endpoint signing secrets while retaining expiring previous secrets for zero-downtime webhook verification.
- **Live Test Fire (`POST /endpoints/:id/test`)**: Send synthetic test events directly from Postman or the dashboard to verify receiver connectivity and HMAC validation.
- **Audit Logging**: Immutable trail of logins, API key creation/revocation, secret rotations, circuit overrides, and DLQ replays.

---

## System Architecture

```mermaid
flowchart LR
    Client["Producer App / Postman"] -->|"POST /api/v1/events (X-API-Key)"| ExpressAPI["Express.js REST API"]
    UserUI["Developer / Admin (Postman / React)"] -->|"JWT Bearer Auth"| ExpressAPI

    ExpressAPI -->|"Transactional Write: Event + Delivery + OutboxEvent"| DB[("MongoDB / Local Atomic Store")]
    Outbox["Outbox Publisher"] -->|"Atomic Claim Pending OutboxEvents"| DB
    Outbox -->|"Publish Job"| Queue["BullMQ / Local Queue Engine"]

    Worker["Delivery Worker"] -->|"Consume Delivery Job"| Queue
    Worker -->|"Check / Update State"| CB["Circuit Breaker (CLOSED / OPEN / HALF_OPEN)"]
    Worker -->|"HTTP POST + HookForge-Signature"| Receiver["Subscriber Webhook Endpoint"]
    Worker -->|"Persist DeliveryAttempt / Schedule Retry / Move to DLQ"| DB

    ExpressAPI -->|"RAG Retrieval + LLM / Local Explainer"| AI["AIService (RAG Troubleshooting)"]
    AI -->|"Sanitized Delivery Logs + Docs Chunks"| DB
```

See [docs/Architecture.md](docs/Architecture.md) for deep engineering trade-offs (Outbox vs. dual-write, Delivery ID vs. Event ID, Redis Lua circuit breakers, and AI safety boundaries).

---

## Core Architecture & Engineering Matrix

| Engineering Area | Implementation in HookForge | Primary Files |
| :--- | :--- | :--- |
| **Node.js Core & ES6+** | `let`/`const`, arrow functions, destructuring, spread, ESM, `async`/`await`, Promises, `fs`, `http`, `path`, `url`, `crypto`, `events` | `backend/src/core/*`, `backend/src/config/env.js` |
| **OOP & Prototypes** | ES6 classes (`AppError`, `BaseService`, `FileLogger`, `NativeHttpServer`) + classic constructor/prototype inheritance (`ComponentNode` -> `LifecycleTracker`) | `backend/src/core/LifecycleTracker.js`, `backend/src/core/BaseService.js` |
| **Event-Driven Architecture** | Custom `HookForgeEventBus extends EventEmitter` with isolated listener errors & event history ring buffer | `backend/src/core/EventBus.js` |
| **Express.js & MVC** | Modular routes, thin controllers, domain services, static & `:param` routes, query filtering, pagination | `backend/src/app.js`, `backend/src/routes/*`, `backend/src/controllers/*` |
| **Middleware Pipeline** | CORS, Helmet, Morgan/FileLogger, JWT auth, API key auth, RBAC, Zod validation, Rate limiting, Centralized error handler | `backend/src/middleware/*` |
| **MongoDB & Mongoose** | 12 normalized schemas, refs/`populate()`, indexes, aggregation analytics, ACID transactions + local atomic fallback | `backend/src/models/*`, `backend/src/storage/*` |
| **Auth & API Security** | `bcryptjs` hashing, JWT sign/verify, logout token blacklist, RBAC (`admin`, `developer`, `viewer`), HMAC-SHA256, `timingSafeEqual` | `backend/src/services/AuthService.js`, `backend/src/services/SignatureService.js` |
| **Async Queues & Distributed Systems** | Transactional Outbox, BullMQ/Redis workers, Exponential backoff + jitter, Distributed Circuit Breaker, DLQ replay | `backend/src/services/*`, `backend/src/workers/*` |
| **AI & RAG** | Document chunking, vector embeddings, cosine similarity retrieval, context-grounded troubleshooting | `backend/src/services/AIService.js` |
| **Testing & Demo Tooling** | Native `node:test`, Supertest end-to-end integration tests, Postman Collection & Local Receiver Simulator | `backend/tests/*`, `docs/HookForge.postman_collection.json` |

---

## Database Design (12 Collections + RAG Store)

1. **Users** — Account credentials (`bcrypt` hash), roles (`admin`, `developer`, `viewer`), profile settings.
2. **Projects** — Multi-tenant workspace isolation (`slug`, owner, environment).
3. **ApiKeys** — Prefixed keys (`hf_live_...`) stored as salted `SHA-256` hashes with scopes & expiration.
4. **Endpoints** — Subscriber URLs, subscribed event types (`["*"]` or `["payment.succeeded"]`), circuit breaker config, active toggle.
5. **EndpointSecrets** — Versioned HMAC signing secrets with rotation timestamps & grace-period expiry.
6. **Events** — Immutable ingested webhook payloads, event type, project ref, and unique `idempotencyKey`.
7. **Deliveries** — Per-endpoint dispatch state (`PENDING`, `PROCESSING`, `SUCCEEDED`, `RETRYING`, `FAILED`, `DEAD_LETTERED`, `CIRCUIT_SKIPPED`).
8. **DeliveryAttempts** — Granular HTTP attempt history (status code, latency ms, response snippet, error code, signature timestamp).
9. **RetryPolicies** — Configurable max attempts, backoff schedule (`[0, 5, 15, 45, 120, 300, 900, 1800]`), jitter %, retryable status codes.
10. **DeadLetters** — Exhausted deliveries preserving original `eventId`, payload, endpoint snapshot, failure summary, and replay state.
11. **OutboxEvents** — Transactional outbox table guaranteeing at-least-once publishing from DB commit to BullMQ.
12. **AuditLogs** — Security & operational audit trail (actor, action, resource, IP, metadata).

See [docs/Schema.md](docs/Schema.md) for the full ER diagram and field specifications.

---

## Project Structure

```text
web dev capstone/
├── backend/
│   ├── src/
│   │   ├── config/          # Env loader, MongoDB & Redis connection managers
│   │   ├── core/            # Node.js primitives (AppError, EventBus, FileLogger, LifecycleTracker, BaseService, NativeHttpServer)
│   │   ├── models/          # 12 Mongoose schemas + indexes
│   │   ├── storage/         # Dual-driver repositories (MongoStore & LocalJsonStore)
│   │   ├── controllers/     # Thin Express HTTP controllers
│   │   ├── services/        # SOLID business services (Auth, Project, ApiKey, Endpoint, Signature, Event, Delivery, Retry, CircuitBreaker, DLQ, Analytics, AI/RAG)
│   │   ├── middleware/      # JWT auth, API key auth, RBAC, validation, rate limit, error handler
│   │   ├── routes/          # /api/v1 REST endpoints
│   │   ├── workers/         # OutboxPublisher & DeliveryWorker processes
│   │   ├── utils/           # Crypto, pagination, vector math helpers
│   │   ├── app.js           # Express application factory
│   │   └── server.js        # Unified runtime bootstrapper
│   ├── examples/
│   │   ├── test-receiver.js # Local webhook receiver simulator (200/400/429/500/slow/drop + HMAC verify)
│   │   └── payloads/        # Ready-to-send sample JSON webhook payloads
│   └── tests/               # Unit & Supertest integration tests
├── docs/
│   ├── Architecture.md
│   ├── Dependencies.md
│   ├── Schema.md
│   ├── API.md
│   ├── HookForge.postman_collection.json
│   └── HookForge.postman_environment.json
├── frontend/                # React + Vite + Tailwind + shadcn/ui + Recharts developer dashboard
├── docker-compose.yml
└── README.md
```

---

## Quick Start (Local Demo Mode & Full Distributed Mode)

### Option A: Zero-Dependency Local Demo Mode (Fastest for Postman Demo)

Requires **Node.js 20+ LTS**. No local MongoDB or Redis installation required!

```bash
# Terminal 1: Start HookForge API + In-Process Outbox & Delivery Worker
cd backend
npm install
cp .env.example .env
npm run dev
# Server starts on http://127.0.0.1:4000

# Terminal 2: Start Local Webhook Test Receiver (simulates subscriber endpoints)
cd backend
npm run receiver
# Receiver starts on http://127.0.0.1:4500
```

### Option B: Full Distributed Mode (Docker Compose + MongoDB Replica Set + Redis + BullMQ)

```bash
docker compose up --build
```

---

## Live Postman Demo Guide (Step-by-Step)

1. **Import into Postman**:
   - Import `docs/HookForge.postman_collection.json`
   - Import `docs/HookForge.postman_environment.json` and select the **HookForge Local** environment.
2. **Follow the Pre-Wired Demo Folder Order** (Postman test scripts automatically capture `jwtToken`, `projectId`, `apiKey`, `endpointId`, `endpointSecret`, `eventId`, `deliveryId`, and `deadLetterId`!):
   1. **Health & System Diagnostics**: `GET /health`, `GET /diagnostics` — verify Node.js core runtime, storage driver, and queue status.
   2. **Register & Login**: `POST /api/v1/auth/register` -> `POST /api/v1/auth/login` (auto-saves `jwtToken`).
   3. **Create Project**: `POST /api/v1/projects` (auto-saves `projectId`).
   4. **Generate API Key**: `POST /api/v1/projects/:projectId/api-keys` (auto-saves raw `apiKey` once; stored hashed in DB).
   5. **Register Healthy Webhook Endpoint**: `POST /api/v1/projects/:projectId/endpoints` pointing to `http://127.0.0.1:4500/webhook?mode=200` (auto-saves `endpointId` & signing `endpointSecret`).
   6. **Ingest Event via API Key**: `POST /api/v1/events` with `X-API-Key: {{apiKey}}` and `Idempotency-Key` -> returns `202 Accepted` with created `eventId` & `deliveries`.
   7. **Inspect Delivery & Attempt Latency**: `GET /api/v1/deliveries/:deliveryId` -> verify `SUCCEEDED`, HTTP `200`, latency ms, and `HookForge-Signature` header; verify receiver log at `GET http://127.0.0.1:4500/events`.
   8. **Verify HMAC Signature & Replay Protection**: `POST /api/v1/signatures/verify` -> test valid signature vs. tampered payload vs. expired timestamp.
   9. **Simulate Failures, Exponential Backoff & Circuit Breaker**:
      - Update endpoint URL to `http://127.0.0.1:4500/webhook?mode=500` (or `mode=429&retryAfter=2`).
      - Send events and watch `GET /api/v1/endpoints/:endpointId/circuit` transition `CLOSED` -> `OPEN` after consecutive failures!
   10. **Dead Letter Queue (DLQ) & Safe Replay**:
       - Switch endpoint back to `?mode=200`.
       - Inspect `GET /api/v1/projects/:projectId/dlq`.
       - Replay via `POST /api/v1/dlq/:deadLetterId/replay` -> creates a **new `deliveryId`** preserving the original `eventId` and succeeds!
   11. **Real-Time Analytics & Audit Logs**: `GET /api/v1/projects/:projectId/analytics` and `GET /api/v1/projects/:projectId/audit-logs`.
   12. **AI Troubleshooting Assistant (RAG)**: `POST /api/v1/ai/ask` with `"Why did my recent webhook delivery fail and why did the circuit breaker open?"` — retrieves real delivery attempts + docs chunks before generating an answer!

---

## REST API Reference

| Category | Method & Path | Auth | Description |
| :--- | :--- | :--- | :--- |
| **System** | `GET /health`, `GET /ready`, `GET /diagnostics` | Public | Liveness, readiness & Node.js runtime diagnostics |
| **Auth** | `POST /api/v1/auth/register`, `POST /login`, `POST /logout`, `GET /me` | Public / JWT | User onboarding, bcrypt auth, JWT & token revocation |
| **Projects** | `POST/GET /api/v1/projects`, `GET/PATCH/DELETE /api/v1/projects/:projectId` | JWT | Multi-tenant project CRUD |
| **API Keys** | `POST/GET /api/v1/projects/:projectId/api-keys`, `DELETE /api/v1/api-keys/:keyId` | JWT | Generate hashed API keys & revoke keys |
| **Endpoints** | `POST/GET /api/v1/projects/:projectId/endpoints`, `GET/PATCH/DELETE /api/v1/endpoints/:id` | JWT | Manage webhook subscriber endpoints |
| **Secrets & Test** | `POST /api/v1/endpoints/:id/rotate-secret`, `POST /api/v1/endpoints/:id/test` | JWT | Rotate HMAC secret & send synthetic test ping |
| **Retry Policies** | `POST/GET /api/v1/projects/:projectId/retry-policies`, `PATCH /api/v1/retry-policies/:id` | JWT | Configure backoff schedule, jitter, max attempts |
| **Event Ingestion** | `POST /api/v1/events`, `GET /api/v1/projects/:projectId/events` | API Key / JWT | Ingest events (with Outbox + Idempotency) & browse events |
| **Deliveries** | `GET /api/v1/deliveries/:id`, `GET /api/v1/projects/:projectId/deliveries` | JWT | Inspect delivery status & attempt latency history |
| **Circuit Breaker** | `GET /api/v1/endpoints/:id/circuit`, `POST /api/v1/endpoints/:id/circuit/reset` | JWT | View `CLOSED`/`OPEN`/`HALF_OPEN` state & manual reset |
| **Dead Letter Queue** | `GET /api/v1/projects/:projectId/dlq`, `POST /api/v1/dlq/:id/replay`, `POST /api/v1/dlq/bulk-replay`, `DELETE /api/v1/dlq/:id` | JWT | Inspect, replay (idempotent/locked), or discard failed deliveries |
| **Signatures** | `POST /api/v1/signatures/verify` | Public / JWT | Verify `HookForge-Signature` (`t=...,v1=...`) & replay tolerance |
| **Analytics & Audit** | `GET /api/v1/projects/:projectId/analytics`, `GET /api/v1/projects/:projectId/audit-logs` | JWT | Real DB-backed success rates, avg latency, DLQ & audit trails |
| **AI Assistant** | `POST /api/v1/ai/ask`, `POST /api/v1/ai/reindex` | JWT | RAG-powered troubleshooting over docs & live delivery logs |

---

## Webhook Security & Signature Verification

Every outgoing delivery includes:

```http
Content-Type: application/json
X-HookForge-Event-Id: evt_...
X-HookForge-Delivery-Id: del_...
X-HookForge-Event-Type: payment.succeeded
HookForge-Signature: t=1796088000,v1=9f8a7b...
```

Signature formula:

```text
signedPayload = `${timestamp}.${rawJsonBody}`
v1 = HMAC_SHA256(endpointSecret, signedPayload)
```

Verification checks both **timing-safe equality (`crypto.timingSafeEqual`)** and **timestamp tolerance** (default 300 seconds) to prevent replay attacks.

---

## Testing & Verification

```bash
cd backend
npm run test:phase1       # Node.js native unit & HTTP foundation tests
npm run test:integration  # Supertest end-to-end API & webhook engine tests
npm test                  # Full unit + Supertest integration suite (15 tests)
```

> **Windows PowerShell Tip:** If PowerShell restricts running `npm.ps1`, run `npm.cmd run dev`, `npm.cmd run receiver`, and `npm.cmd test` instead.

---

## Documentation Index

- [Architecture & Engineering Trade-offs](docs/Architecture.md)
- [Dependencies & Technology Mapping](docs/Dependencies.md)
- [Database Schema & ER Diagram](docs/Schema.md)
- [Postman Collection](docs/HookForge.postman_collection.json)
- [Postman Environment](docs/HookForge.postman_environment.json)
