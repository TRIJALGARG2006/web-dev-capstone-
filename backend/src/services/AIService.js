import fs from 'node:fs/promises';
import path from 'node:path';
import { BaseService } from '../core/BaseService.js';

const BUILTIN_KNOWLEDGE = [
  {
    source: 'kb://http-status-troubleshooting',
    title: 'HTTP Status Code Retry & Failure Guide',
    content:
      'HTTP 429 (Too Many Requests) indicates rate limiting on the subscriber endpoint. HookForge respects the Retry-After header and retries with exponential backoff + jitter. HTTP 5xx (500, 502, 503, 504) and HTTP 408 (Request Timeout) are transient errors and are automatically retried up to the configured maxAttempts (default 8 attempts: 0s, 5s, 15s, 45s, 2m, 5m, 15m, 30m). Permanent 4xx errors such as HTTP 400 (Bad Request), 401 (Unauthorized), or 404 (Not Found) are NOT retried by default and move immediately to the Dead Letter Queue.',
  },
  {
    source: 'kb://circuit-breaker-guide',
    title: 'Distributed Circuit Breaker States & Recovery',
    content:
      'HookForge protects worker concurrency with a per-endpoint Redis-backed circuit breaker. In CLOSED state, requests flow normally. After reaching circuitThreshold consecutive failures (default 3), the circuit transitions to OPEN and defers requests for circuitCooldownMs (default 15000ms). After cooldown expires, a single probe is allowed in HALF_OPEN state; if it succeeds, the circuit closes back to CLOSED; if it fails, it re-opens immediately.',
  },
  {
    source: 'kb://hmac-signature-replay',
    title: 'HMAC-SHA256 Signatures & Replay Protection',
    content:
      'HookForge signs every webhook POST with HookForge-Signature: t=UNIX_TIMESTAMP,v1=HEX_SIGNATURE using HMAC-SHA256 over `${timestamp}.${rawJsonBody}`. Receivers must verify signatures with crypto.timingSafeEqual and enforce timestamp tolerance (default 300 seconds) to prevent replay attacks. Secret rotation keeps previous secrets active during a configurable grace period.',
  },
  {
    source: 'kb://dlq-and-outbox',
    title: 'Transactional Outbox & Dead Letter Queue Replay',
    content:
      'Events ingested via POST /api/v1/events are written atomically with Delivery and OutboxEvent records. Exhausted or permanent-4xx deliveries are placed in the Dead Letter Queue (DLQ). Replaying a DLQ record preserves the original eventId while minting a brand new deliveryId execution identity and acquiring an atomic lock to prevent duplicate concurrent replays.',
  },
];

const tokenize = (text) =>
  String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

const cosineSimilarity = (vecA, vecB) => {
  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const [k, v] of vecA.entries()) {
    magA += v * v;
    if (vecB.has(k)) dot += v * vecB.get(k);
  }
  for (const v of vecB.values()) magB += v * v;
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
};

/**
 * Retrieval-Augmented Generation (RAG) Developer Assistant:
 * 1. Ingests & chunks HookForge docs + troubleshooting knowledge.
 * 2. Computes TF-IDF vector representations (and optional Gemini/OpenAI calls).
 * 3. Retrieves top-K matching chunks + authorized live DB delivery/circuit/DLQ context.
 * 4. Produces grounded explanations without ever mutating state or fabricating records.
 */
export class AIService extends BaseService {
  constructor({
    store,
    projectService,
    circuitBreaker,
    logger,
    eventBus,
    config,
  }) {
    super({ name: 'AIService', logger, eventBus, config });
    this.store = store;
    this.projectService = projectService;
    this.circuitBreaker = circuitBreaker;
    this.chunks = [];
    this.idf = new Map();
    this.indexed = false;
  }

  async indexKnowledgeBase() {
    const rawDocs = [...BUILTIN_KNOWLEDGE];
    const repoRoot = path.resolve(this.config.app.rootDir, '..');
    const docFiles = [
      path.join(repoRoot, 'docs', 'Architecture.md'),
      path.join(repoRoot, 'README.md'),
    ];

    for (const filePath of docFiles) {
      try {
        const content = await fs.readFile(filePath, 'utf8');
        const paragraphs = content
          .split(/\n#{1,3}\s+/)
          .map((p) => p.trim())
          .filter((p) => p.length > 60);

        paragraphs.slice(0, 20).forEach((chunkText, idx) => {
          rawDocs.push({
            source: path.basename(filePath),
            title: `${path.basename(filePath)} section #${idx + 1}`,
            content: chunkText.slice(0, 1200),
          });
        });
      } catch {
        // Optional doc file missing in isolated test contexts
      }
    }

    const docFreq = new Map();
    const tokenizedChunks = rawDocs.map((doc) => {
      const tokens = tokenize(`${doc.title} ${doc.content}`);
      const unique = new Set(tokens);
      for (const tok of unique) {
        docFreq.set(tok, (docFreq.get(tok) || 0) + 1);
      }
      return { ...doc, tokens };
    });

    const totalDocs = Math.max(1, tokenizedChunks.length);
    this.idf.clear();
    for (const [term, df] of docFreq.entries()) {
      this.idf.set(term, Math.log((totalDocs + 1) / (df + 1)) + 1);
    }

    this.chunks = tokenizedChunks.map((chunk, idx) => ({
      id: `chunk_${idx + 1}`,
      source: chunk.source,
      title: chunk.title,
      content: chunk.content,
      vector: this.#embedTokens(chunk.tokens),
    }));

    this.indexed = true;
    return { chunksIndexed: this.chunks.length };
  }

  #embedTokens(tokens) {
    const tf = new Map();
    for (const tok of tokens) {
      tf.set(tok, (tf.get(tok) || 0) + 1);
    }
    const vec = new Map();
    for (const [tok, count] of tf.entries()) {
      const weight = (count / Math.max(1, tokens.length)) * (this.idf.get(tok) || 1);
      vec.set(tok, weight);
    }
    return vec;
  }

  async retrieveRelevantChunks(query, topK = 4) {
    if (!this.indexed) {
      await this.indexKnowledgeBase();
    }
    const qVec = this.#embedTokens(tokenize(query));
    return this.chunks
      .map((chunk) => ({
        id: chunk.id,
        source: chunk.source,
        title: chunk.title,
        content: chunk.content,
        score: Number(cosineSimilarity(qVec, chunk.vector).toFixed(4)),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK);
  }

  async ask(user, { question, projectId = null, deliveryId = null, endpointId = null }) {
    return this.execute('ask', async () => {
      const retrievedDocs = await this.retrieveRelevantChunks(question, 4);

      const liveContext = {
        delivery: null,
        attempts: [],
        endpoint: null,
        circuit: null,
        recentFailures: [],
        dlqItems: [],
      };

      if (projectId) {
        await this.projectService.getProject(user, projectId);
        const [failuresRes, dlqRes] = await Promise.all([
          this.store.findMany(
            'deliveries',
            {
              projectId,
              status: { $in: ['FAILED', 'RETRYING', 'DEAD_LETTERED', 'CIRCUIT_SKIPPED'] },
            },
            { sort: { createdAt: -1 }, page: 1, limit: 5 },
          ),
          this.store.findMany(
            'deadLetters',
            { projectId },
            { sort: { createdAt: -1 }, page: 1, limit: 5 },
          ),
        ]);
        liveContext.recentFailures = failuresRes.items;
        liveContext.dlqItems = dlqRes.items;
      }

      if (deliveryId) {
        const delivery = await this.store.findById('deliveries', deliveryId);
        if (delivery) {
          await this.projectService.getProject(user, delivery.projectId);
          liveContext.delivery = delivery;
          const attempts = await this.store.findMany(
            'deliveryAttempts',
            { deliveryId },
            { sort: { attemptNumber: 1 }, page: 1, limit: 20 },
          );
          liveContext.attempts = attempts.items;
          endpointId = endpointId || delivery.endpointId;
        }
      }

      if (endpointId) {
        const endpoint = await this.store.findById('endpoints', endpointId);
        if (endpoint) {
          await this.projectService.getProject(user, endpoint.projectId);
          liveContext.endpoint = endpoint;
          liveContext.circuit = await this.circuitBreaker.getState(endpoint.id);
        }
      }

      const llmResult = await this.#tryExternalLlm(question, retrievedDocs, liveContext);

      return {
        answer: llmResult ? llmResult.answer : this.#buildGroundedFallbackAnswer(question, retrievedDocs, liveContext),
        provider: llmResult ? llmResult.provider : 'hookforge-local-rag',
        readOnlyGuardrail: true,
        citations: retrievedDocs.map((d) => ({
          id: d.id,
          source: d.source,
          title: d.title,
          score: d.score,
        })),
        inspectedContext: {
          deliveryId: liveContext.delivery?.id || null,
          attemptCount: liveContext.attempts.length,
          endpointId: liveContext.endpoint?.id || null,
          circuitState: liveContext.circuit?.state || null,
          recentFailureCount: liveContext.recentFailures.length,
          dlqCount: liveContext.dlqItems.length,
        },
      };
    });
  }

  async #tryExternalLlm(question, docs, liveContext) {
    const provider = this.config?.ai?.provider || 'auto';
    const systemPrompt = [
      'You are the HookForge Webhook Reliability AI Assistant.',
      'Answer strictly using the retrieved documentation chunks and live database context provided.',
      'Never invent delivery IDs, status codes, or attempt histories.',
      'You are read-only and cannot modify configurations or trigger replays directly.',
    ].join(' ');

    const contextPayload = JSON.stringify({ docs, liveContext }, null, 2);
    const userPrompt = `Question: ${question}\n\nRetrieved Context:\n${contextPayload}`;

    if (
      (provider === 'gemini' || provider === 'auto') &&
      this.config?.ai?.geminiApiKey
    ) {
      try {
        const model = this.config.ai.model || 'gemini-2.0-flash';
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.config.ai.geminiApiKey}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (res.ok) {
          const data = await res.json();
          const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (text) return { provider: `gemini:${model}`, answer: text };
        }
      } catch (err) {
        await this.logger?.warn('Gemini API fallback to local RAG', {
          error: err.message,
        });
      }
    }

    if (
      (provider === 'openai' || provider === 'auto') &&
      this.config?.ai?.openaiApiKey
    ) {
      try {
        const model = this.config.ai.model || 'gpt-4o-mini';
        const res = await fetch('https://api.openai.com/v1/chat/completions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.ai.openaiApiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            temperature: 0.2,
          }),
          signal: AbortSignal.timeout(12000),
        });
        if (res.ok) {
          const data = await res.json();
          const text = data?.choices?.[0]?.message?.content;
          if (text) return { provider: `openai:${model}`, answer: text };
        }
      } catch (err) {
        await this.logger?.warn('OpenAI API fallback to local RAG', {
          error: err.message,
        });
      }
    }

    return null;
  }

  #buildGroundedFallbackAnswer(question, docs, liveContext) {
    const lines = [];
    lines.push(`**HookForge RAG Diagnostic Summary** for: "${question}"`);

    if (liveContext.delivery) {
      const d = liveContext.delivery;
      lines.push(
        `\n**Inspected Delivery (\`${d.id}\`)**: Status is **${d.status}**, attempts=${d.attemptCount}/${d.maxAttempts}, lastStatusCode=${d.lastStatusCode ?? 'N/A'}, lastError=${d.lastError || 'None'}.`,
      );
      if (liveContext.attempts.length > 0) {
        const summary = liveContext.attempts
          .map(
            (a) =>
              `#${a.attemptNumber} -> ${a.responseStatus || a.errorCode} (${a.latencyMs}ms)`,
          )
          .join(', ');
        lines.push(`- **Attempt Timeline**: ${summary}`);
      }
    }

    if (liveContext.circuit) {
      const c = liveContext.circuit;
      lines.push(
        `\n**Circuit Breaker (\`${c.endpointId}\`)**: State is **${c.state}**, consecutiveFailures=${c.consecutiveFailures}, totalOpened=${c.totalOpenedCount}${c.lastFailureReason ? `, lastReason="${c.lastFailureReason}"` : ''}.`,
      );
    }

    if (liveContext.recentFailures.length > 0) {
      const items = liveContext.recentFailures
        .map(
          (f) =>
            `\`${f.id}\` (${f.eventType}: ${f.status}, code=${f.lastStatusCode ?? 'N/A'}, err="${f.lastError || 'N/A'}")`,
        )
        .join('; ');
      lines.push(`\n**Recent Project Failures**: ${items}`);
    }

    if (liveContext.dlqItems.length > 0) {
      lines.push(
        `\n**Dead Letter Queue**: ${liveContext.dlqItems.length} recent DLQ entries found (latest: \`${liveContext.dlqItems[0].id}\`, reason: "${liveContext.dlqItems[0].failureReason}"). You can replay via \`POST /api/v1/dlq/${liveContext.dlqItems[0].id}/replay\` once the subscriber endpoint is healthy.`,
      );
    }

    lines.push('\n**Relevant Knowledge Retrieved**:');
    for (const doc of docs.slice(0, 2)) {
      lines.push(`- **${doc.title}** (${doc.source}): ${doc.content}`);
    }

    return lines.join('\n');
  }
}
