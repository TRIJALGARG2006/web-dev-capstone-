# HookForge Dependencies & Phased Stack Plan

## 1. Runtime & Infrastructure Requirements

- **Node.js**: v20+ LTS (native ES Modules, `node:test`, `fetch`, `crypto.timingSafeEqual`)
- **MongoDB**: 7.0+ (configured as single-node Replica Set `rs0` in Docker Compose for ACID transactions)
- **Redis**: 7.2+ (BullMQ job queues, atomic circuit breaker state, rate limiting, replay locks)
- **Docker & Docker Compose**: Local orchestration for API, Worker, Outbox Publisher, MongoDB, Redis, and Frontend

---

## 2. Backend Dependencies (`backend/package.json`)

| Phase | Package | Purpose |
| :--- | :--- | :--- |
| Phase 1 | *(None — Node.js built-ins only)* | `node:http`, `node:fs/promises`, `node:path`, `node:url`, `node:events`, `node:crypto`, `node:test` |
| Phase 2 | `express` | REST API routing and middleware pipeline |
| Phase 2 | `dotenv` | Environment file loading compatibility |
| Phase 2 | `cors`, `helmet`, `morgan` | Security headers, CORS policy, HTTP access logging |
| Phase 2 | `express-rate-limit` | API rate limiting |
| Phase 2 | `zod` | Request payload, query, and parameter validation |
| Phase 3 | `mongoose` | MongoDB ODM, schemas, validation, aggregation, transactions |
| Phase 3 | `bcryptjs` *(or `bcrypt`)* | Password hashing (salted cost factor) |
| Phase 3 | `jsonwebtoken` | JWT access/refresh signing and verification |
| Phase 4 | `ioredis` | Redis client for BullMQ, circuit breakers, token blacklist, locks |
| Phase 4 | `bullmq` | Distributed job queue, delayed retries, concurrency, backoff |
| Phase 8 | `@google/genai` or `openai` | LLM generation + embedding generation for RAG assistant |
| Phase 9 | `jest`, `supertest` | Automated unit & HTTP integration testing |

---

## 3. Frontend Dependencies (`frontend/package.json` — Phase 7)

| Package | Purpose |
| :--- | :--- |
| `react`, `react-dom` | UI component runtime |
| `react-router-dom` | Multi-page dashboard routing (12 views) |
| `vite` | Fast bundler & dev server |
| `tailwindcss` | Dark-first utility styling |
| `lucide-react` | Minimalist developer icons |
| `recharts` | Delivery throughput, latency & failure analytics charts |
| `axios` | Typed API client with JWT interceptors |
| `clsx`, `tailwind-merge` | shadcn/ui component styling utilities |
