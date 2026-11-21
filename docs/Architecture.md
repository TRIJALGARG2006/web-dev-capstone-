# HookForge System Architecture

## 1. Architectural Overview

HookForge separates **control-plane API operations**, **high-throughput event ingestion**, **transactional outbox publishing**, and **asynchronous webhook delivery workers** into independently scalable components backed by **MongoDB (Replica Set)** and **Redis**.

```mermaid
flowchart LR
    Dev["Developer / Producer App"] -->|"POST /api/v1/events (API Key)"| API["Express API Server"]
    UI["Developer Dashboard (React)"] -->|"JWT + REST"| API

    API -->|"ACID Transaction: Event + Delivery + OutboxEvent"| Mongo[("MongoDB Replica Set")]
    Outbox["Outbox Publisher Process"] -->|"Poll / Watch Pending OutboxEvents"| Mongo
    Outbox -->|"Enqueue Delivery Jobs"| Redis[("Redis + BullMQ")]

    Worker["BullMQ Delivery Workers"] -->|"Consume Jobs"| Redis
    Worker -->|"Check / Update State (Lua/Atomic)"| CB["Redis Circuit Breaker"]
    Worker -->|"HTTP POST + HookForge-Signature"| Sub["Subscriber Webhook Endpoints"]
    Worker -->|"Attempts, Status, DLQ, AuditLogs"| Mongo

    API -->|"RAG Query + Vector Search"| AI["AIService (Gemini / OpenAI)"]
    AI -->|"Chunks + Embeddings + Delivery Context"| Mongo
```

---

## 2. Core Design Decisions & Trade-offs

### 2.1 Transactional Outbox Pattern (MongoDB -> BullMQ)
- **Problem**: Writing to MongoDB and publishing to BullMQ/Redis in the same HTTP request is non-atomic. If Redis fails after MongoDB commits (or vice versa), events are silently lost or orphaned.
- **Decision**: `POST /api/v1/events` persists the `Event`, pending `Delivery` records, and `OutboxEvent` records inside a **MongoDB multi-document transaction** (`session.withTransaction()`). A dedicated `OutboxPublisher` worker claims pending `OutboxEvent` documents atomically (`findOneAndUpdate`) and enqueues jobs into BullMQ with deterministic `jobId` deduplication.
- **Trade-off**: Adds slight dispatch latency (sub-second polling interval or change-stream trigger) and requires MongoDB Replica Set mode in Docker Compose, in exchange for guaranteed at-least-once event-to-queue durability.

### 2.2 Delivery Identity vs. Event Identity
- **Event Identity (`eventId`)**: Immutable identity of the ingested domain payload (and optional client-supplied `idempotencyKey` per project).
- **Delivery Identity (`deliveryId`)**: Unique identity for dispatching one event to one subscriber endpoint.
- **Replay Semantics**: Replaying from the Dead Letter Queue preserves the original `eventId` (and marks `replayedFromDeliveryId`) while minting a **new `deliveryId`** and `executionId`, ensuring receiver-side replay audits and duplicate-replay distributed locking work cleanly.

### 2.3 Distributed Circuit Breaker in Redis
- **Problem**: Multiple worker instances can simultaneously hammer an unresponsive subscriber endpoint, exhausting worker concurrency and connection pools.
- **Decision**: Each endpoint maintains a circuit state (`CLOSED`, `OPEN`, `HALF_OPEN`) in Redis using atomic Lua scripts / `MULTI` operations for failure counting, open-until timestamps, and single/limited probe admission in `HALF_OPEN`.
- **Trade-off**: Small Redis round-trip per delivery attempt vs. global protection across horizontally scaled workers.

### 2.4 Native Node.js HTTP Foundation + Express Application Layer
- **Decision**: Background worker and outbox processes expose lightweight `/health` and `/metrics` endpoints using `core/NativeHttpServer.js` (`node:http`, `node:url`, `node:fs`), keeping workers free of Express middleware overhead while `app.js` uses Express for the full REST API.

### 2.5 RAG & AI Safety Boundaries
- **Decision**: `AIService` performs retrieval over indexed HookForge architecture docs, HTTP/webhook troubleshooting playbooks, and sanitized user-authorized delivery attempt records before calling the LLM.
- **Guardrail**: The AI layer is strictly **read-only**—it cannot mutate endpoint configurations, rotate secrets, or trigger DLQ replays without explicit user action through authenticated REST endpoints.

---

## 3. Low-Level Design (LLD) Module Boundaries

| Layer | Responsibility | Key Modules |
| :--- | :--- | :--- |
| **Config** | Env parsing, validation, DB & Redis clients | `env.js`, `database.js`, `redis.js` |
| **Core** | Node.js primitives: errors, event bus, file logger, prototype lifecycle tracker, native HTTP | `AppError.js`, `EventBus.js`, `FileLogger.js`, `LifecycleTracker.js`, `BaseService.js`, `NativeHttpServer.js` |
| **Models** | 12 Mongoose schemas, indexes, validation | `User`, `Project`, `ApiKey`, `Endpoint`, `EndpointSecret`, `Event`, `Delivery`, `DeliveryAttempt`, `RetryPolicy`, `DeadLetter`, `OutboxEvent`, `AuditLog` |
| **Controllers** | Request parsing, response formatting, delegating to services | Thin HTTP handlers only |
| **Services** | Pure business logic & SOLID domain abstractions | `SignatureService`, `EventService`, `DeliveryService`, `QueueService`, `OutboxPublisher`, `RetryScheduler`, `CircuitBreaker`, `WebhookDispatcher`, `DeadLetterService`, `AIService` |
| **Middleware** | JWT, API key auth, RBAC, schema validation, rate limiting, centralized error handler | `auth.js`, `apiKeyAuth.js`, `rbac.js`, `validate.js`, `rateLimiter.js`, `errorHandler.js` |
