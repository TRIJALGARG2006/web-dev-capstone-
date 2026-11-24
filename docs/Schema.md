# HookForge Database Schema & ER Diagram

HookForge models **12 core collections** (plus `revoked_tokens` for JWT invalidation) implemented as Mongoose ODM schemas in `backend/src/models/` and mirrored by the atomic `LocalJsonStore` for zero-dependency local demos.

## Entity-Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ PROJECTS : owns
    PROJECTS ||--o{ API_KEYS : issues
    PROJECTS ||--o{ ENDPOINTS : contains
    PROJECTS ||--o{ RETRY_POLICIES : defines
    PROJECTS ||--o{ EVENTS : ingests
    PROJECTS ||--o{ AUDIT_LOGS : tracks
    ENDPOINTS ||--o{ ENDPOINT_SECRETS : signs_with
    ENDPOINTS }o--|| RETRY_POLICIES : uses
    EVENTS ||--o{ DELIVERIES : fans_out_to
    ENDPOINTS ||--o{ DELIVERIES : receives
    DELIVERIES ||--o{ DELIVERY_ATTEMPTS : records
    DELIVERIES ||--o| OUTBOX_EVENTS : enqueued_via
    DELIVERIES ||--o| DEAD_LETTERS : escalates_to
```

## Collection Summary

| # | Collection | Key Fields & Indexes | Purpose |
| :--- | :--- | :--- | :--- |
| 1 | `users` | `id` (uniq), `email` (uniq), `passwordHash`, `role` | Developer/Admin/Viewer accounts |
| 2 | `projects` | `id` (uniq), `(ownerId, slug)` (uniq), `environment` | Multi-tenant project isolation |
| 3 | `api_keys` | `id` (uniq), `keyHash` (uniq), `projectId`, `scopes`, `revokedAt` | Hashed ingestion API keys |
| 4 | `endpoints` | `id` (uniq), `(projectId, isActive)`, `url`, `eventTypes` | Subscriber webhook targets |
| 5 | `endpoint_secrets` | `id` (uniq), `(endpointId, isPrimary)`, `version`, `expiresAt` | Versioned HMAC signing secrets + grace rotation |
| 6 | `events` | `id` (uniq), `(projectId, idempotencyKey)` (uniq), `type`, `payload` | Immutable ingested domain events |
| 7 | `deliveries` | `id` (uniq), `(projectId, status, createdAt)`, `replayedFromDeliveryId` | Per-endpoint delivery execution state |
| 8 | `delivery_attempts` | `id` (uniq), `deliveryId`, `responseStatus`, `latencyMs`, `success` | Attempt-by-attempt HTTP trace |
| 9 | `retry_policies` | `id` (uniq), `projectId`, `backoffSeconds`, `jitterRatio` | Exponential backoff & status rules |
| 10 | `dead_letters` | `id` (uniq), `deliveryId` (uniq), `eventId`, `status`, `replayedDeliveryId` | Exhausted deliveries & safe replay state |
| 11 | `outbox_events` | `id` (uniq), `(status, createdAt)`, `aggregateId`, `topic` | Transactional outbox queue durability |
| 12 | `audit_logs` | `id` (uniq), `(projectId, createdAt)`, `actorId`, `action` | Security & operational audit trail |
