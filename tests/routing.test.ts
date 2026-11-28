import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkProviderHealth,
  discoverProviderModels,
  routeChatRequest,
  routeChatStreamRequest,
  validateClientBaseUrl,
  type RouteAttemptLog,
  type RouteTarget,
} from '../src/lib/routerEngine';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

async function withMockFetch(
  impl: (url: string, init?: RequestInit) => Promise<Response> | Response,
  fn: () => Promise<void>
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return impl(url, init);
  }) as typeof fetch;

  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('routeChatRequest: selects first healthy provider and records single success attempt', async () => {
  const seenCalls: Array<{ url: string; auth: string | null; model: string }> = [];

  await withMockFetch(
    async (url, init) => {
      const headers = new Headers(init?.headers);
      const parsedBody = JSON.parse(String(init?.body || '{}')) as { model?: string };
      seenCalls.push({
        url,
        auth: headers.get('Authorization'),
        model: parsedBody.model ?? '',
      });
      return jsonResponse({
        choices: [{ message: { content: 'Hello from primary!' } }],
        usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
      });
    },
    async () => {
      const targets: RouteTarget[] = [
        {
          providerId: 'prov-primary',
          providerName: 'Primary OpenAI',
          kind: 'openai-compat',
          baseUrl: 'https://primary.example.com/v1',
          model: 'gpt-4.1-mini',
          keys: [{ id: 'k1', apiKey: 'sk-primary-1' }],
        },
        {
          providerId: 'prov-backup',
          providerName: 'Backup OpenAI',
          kind: 'openai-compat',
          baseUrl: 'https://backup.example.com/v1',
          model: 'deepseek-chat',
          keys: [{ id: 'k2', apiKey: 'sk-backup-1' }],
        },
      ];

      const res = await routeChatRequest({
        targets,
        messages: [{ role: 'user', content: 'Hi' }],
        systemInstruction: 'Be helpful.',
        agentMode: 'off',
      });

      assert.equal(res.text, 'Hello from primary!');
      assert.equal(res.providerId, 'prov-primary');
      assert.equal(res.model, 'gpt-4.1-mini');
      assert.equal(res.usedKeyId, 'k1');
      assert.deepEqual(res.usage, {
        promptTokens: 12,
        completionTokens: 8,
        totalTokens: 20,
      });
      assert.equal(res.attempts.length, 1);
      assert.equal(res.attempts[0].status, 'success');
      assert.equal(seenCalls.length, 1);
      assert.equal(seenCalls[0].url, 'https://primary.example.com/v1/chat/completions');
      assert.equal(seenCalls[0].auth, 'Bearer sk-primary-1');
    }
  );
});

test('routeChatRequest: fails over from rate-limited key (429) to second key on same provider', async () => {
  await withMockFetch(
    async (_url, init) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get('Authorization');
      if (auth === 'Bearer sk-key-1') {
        return jsonResponse({ error: { message: 'Rate limit exceeded' } }, 429);
      }
      return jsonResponse({
        choices: [{ message: { content: 'Recovered with key 2' } }],
        usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
      });
    },
    async () => {
      const res = await routeChatRequest({
        targets: [
          {
            providerId: 'prov-pool',
            providerName: 'Key Pool Provider',
            kind: 'openai-compat',
            baseUrl: 'https://pool.example.com/v1',
            model: 'llama-3.3-70b',
            keys: [
              { id: 'key-1', apiKey: 'sk-key-1' },
              { id: 'key-2', apiKey: 'sk-key-2' },
            ],
          },
        ],
        messages: [{ role: 'user', content: 'Test failover' }],
        systemInstruction: 'System',
        agentMode: 'off',
      });

      assert.equal(res.text, 'Recovered with key 2');
      assert.equal(res.usedKeyId, 'key-2');
      assert.equal(res.attempts.length, 2);
      assert.equal(res.attempts[0].keyId, 'key-1');
      assert.equal(res.attempts[0].status, 'rate_limited');
      assert.equal(res.attempts[0].httpStatus, 429);
      assert.equal(res.attempts[1].keyId, 'key-2');
      assert.equal(res.attempts[1].status, 'success');
    }
  );
});

test('routeChatRequest: executes multi-provider fallback chain across unconfigured Gemini, 503 failure, and healthy fallback', async () => {
  const calledUrls: string[] = [];

  await withMockFetch(
    async (url) => {
      calledUrls.push(url);
      if (url.includes('tier2.example.com')) {
        return jsonResponse({ error: { message: 'Upstream unavailable' } }, 503);
      }
      if (url.includes('generativelanguage.googleapis.com')) {
        return jsonResponse({
          candidates: [
            {
              content: {
                parts: [{ text: 'Fallback Gemini reply' }],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 10,
            candidatesTokenCount: 6,
            totalTokenCount: 16,
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
    async () => {
      const res = await routeChatRequest({
        targets: [
          {
            providerId: 'gemini-empty',
            providerName: 'Unconfigured Gemini',
            kind: 'built-in-gemini',
            model: 'gemini-2.5-flash',
            keys: [],
          },
          {
            providerId: 'tier-2',
            providerName: 'Downstream 503',
            kind: 'openai-compat',
            baseUrl: 'https://tier2.example.com/v1',
            model: 'gpt-4.1-mini',
            keys: [{ id: 't2k1', apiKey: 'sk-t2' }],
          },
          {
            providerId: 'gemini-ok',
            providerName: 'Configured Gemini',
            kind: 'built-in-gemini',
            model: 'gemini-2.0-flash',
            keys: [{ id: 'gk1', apiKey: 'AIza-test-key' }],
          },
        ],
        messages: [{ role: 'user', content: 'Fallback please' }],
        systemInstruction: 'System',
        agentMode: 'off',
      });

      assert.equal(res.text, 'Fallback Gemini reply');
      assert.equal(res.providerId, 'gemini-ok');
      assert.equal(res.model, 'gemini-2.0-flash');
      assert.equal(res.attempts.length, 3);
      assert.equal(res.attempts[0].status, 'failed');
      assert.equal(res.attempts[0].httpStatus, 401);
      assert.equal(res.attempts[1].status, 'failed');
      assert.equal(res.attempts[1].httpStatus, 503);
      assert.equal(res.attempts[2].status, 'success');
      assert.equal(calledUrls.length, 2);
    }
  );
});

test('routeChatRequest: retries OpenAI-compatible target without tools when model rejects tool schema', async () => {
  const bodySnapshots: Array<{ hasTools: boolean }> = [];

  await withMockFetch(
    async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}')) as { tools?: unknown[] };
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0;
      bodySnapshots.push({ hasTools });
      if (hasTools) {
        return jsonResponse(
          { error: { message: 'This model does not support tool/function calling' } },
          400
        );
      }
      return jsonResponse({
        choices: [{ message: { content: 'Plain answer without tools' } }],
      });
    },
    async () => {
      const res = await routeChatRequest({
        targets: [
          {
            providerId: 'no-tools-prov',
            providerName: 'No-Tools Model',
            kind: 'openai-compat',
            baseUrl: 'https://notools.example.com/v1',
            model: 'legacy-model',
            keys: [{ id: 'k1', apiKey: 'sk-1' }],
          },
        ],
        messages: [{ role: 'user', content: 'Inspect files' }],
        systemInstruction: 'System',
        agentMode: 'build',
      });

      assert.equal(res.text, 'Plain answer without tools');
      assert.deepEqual(bodySnapshots, [{ hasTools: true }, { hasTools: false }]);
      assert.equal(res.attempts.length, 1);
      assert.equal(res.attempts[0].status, 'success');
    }
  );
});

test('routeChatRequest: throws with full attempts history when every target fails', async () => {
  await withMockFetch(
    async () => jsonResponse({ error: { message: 'Internal failure' } }, 500),
    async () => {
      await assert.rejects(
        () =>
          routeChatRequest({
            targets: [
              {
                providerId: 'p1',
                providerName: 'Provider 1',
                kind: 'openai-compat',
                baseUrl: 'https://p1.example.com/v1',
                model: 'm1',
                keys: [{ id: 'k1', apiKey: 'sk-1' }],
              },
              {
                providerId: 'p2',
                providerName: 'Provider 2',
                kind: 'openai-compat',
                baseUrl: 'https://p2.example.com/v1',
                model: 'm2',
                keys: [{ id: 'k2', apiKey: 'sk-2' }],
              },
            ],
            messages: [{ role: 'user', content: 'Hello' }],
            systemInstruction: 'System',
            agentMode: 'off',
          }),
        (err: unknown) => {
          const e = err as Error & { attempts?: RouteAttemptLog[] };
          assert.match(e.message, /HTTP 500/);
          assert.equal(e.attempts?.length, 2);
          assert.equal(e.attempts?.[0].providerId, 'p1');
          assert.equal(e.attempts?.[1].providerId, 'p2');
          return true;
        }
      );
    }
  );
});

test('routeChatStreamRequest: falls back before first token, and never restarts mid-stream after tokens emit', async () => {
  // Case 1: Primary returns 503 before emitting any tokens -> fallback streams cleanly
  const receivedTokens: string[] = [];
  await withMockFetch(
    async (url) => {
      if (url.includes('stream1.example.com')) {
        return jsonResponse({ error: { message: 'Overloaded' } }, 503);
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"stream!"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}\n\n',
        'data: [DONE]\n\n',
      ]);
    },
    async () => {
      const res = await routeChatStreamRequest({
        targets: [
          {
            providerId: 's1',
            providerName: 'Stream Primary',
            kind: 'openai-compat',
            baseUrl: 'https://stream1.example.com/v1',
            model: 'm1',
            keys: [{ id: 'k1', apiKey: 'sk-1' }],
          },
          {
            providerId: 's2',
            providerName: 'Stream Backup',
            kind: 'openai-compat',
            baseUrl: 'https://stream2.example.com/v1',
            model: 'm2',
            keys: [{ id: 'k2', apiKey: 'sk-2' }],
          },
        ],
        messages: [{ role: 'user', content: 'Hi' }],
        systemInstruction: 'System',
        agentMode: 'off',
        onToken: (t) => receivedTokens.push(t),
      });

      assert.equal(res.text, 'Hello stream!');
      assert.deepEqual(receivedTokens, ['Hello ', 'stream!']);
      assert.equal(res.providerId, 's2');
      assert.equal(res.attempts.length, 2);
      assert.equal(res.attempts[0].status, 'failed');
      assert.equal(res.attempts[1].status, 'success');
    }
  );

  // Case 2: Primary emits a token then drops stream -> must NOT silently fall back to Target 2
  let backupCalled = false;
  const partialTokens: string[] = [];
  await withMockFetch(
    async (url) => {
      if (url.includes('stream2.example.com')) {
        backupCalled = true;
        return sseResponse(['data: {"choices":[{"delta":{"content":"Should not run"}}]}\n\n']);
      }
      const encoder = new TextEncoder();
      let step = 0;
      const brokenStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (step === 0) {
            step += 1;
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"Partial "}}]}\n\n')
            );
          } else {
            controller.error(new Error('Network dropped mid-stream'));
          }
        },
      });
      return new Response(brokenStream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
    async () => {
      await assert.rejects(
        () =>
          routeChatStreamRequest({
            targets: [
              {
                providerId: 's1',
                providerName: 'Stream Primary',
                kind: 'openai-compat',
                baseUrl: 'https://stream1.example.com/v1',
                model: 'm1',
                keys: [{ id: 'k1', apiKey: 'sk-1' }],
              },
              {
                providerId: 's2',
                providerName: 'Stream Backup',
                kind: 'openai-compat',
                baseUrl: 'https://stream2.example.com/v1',
                model: 'm2',
                keys: [{ id: 'k2', apiKey: 'sk-2' }],
              },
            ],
            messages: [{ role: 'user', content: 'Hi' }],
            systemInstruction: 'System',
            agentMode: 'off',
            onToken: (t) => partialTokens.push(t),
          }),
        (err: unknown) => {
          const e = err as Error & { emittedTokens?: boolean; attempts?: RouteAttemptLog[] };
          assert.equal(e.emittedTokens, true);
          assert.equal(e.attempts?.length, 1);
          return true;
        }
      );

      assert.equal(backupCalled, false);
      assert.deepEqual(partialTokens, ['Partial ']);
    }
  );
});

test('validateClientBaseUrl, checkProviderHealth, and discoverProviderModels handle LAN URLs, /models fallback, and model lists', async () => {
  // Local/LAN HTTP endpoints are allowed; non-http protocols are rejected
  assert.equal(validateClientBaseUrl('http://localhost:11434/v1').hostname, 'localhost');
  assert.equal(validateClientBaseUrl('http://192.168.1.50:1234/v1').hostname, '192.168.1.50');
  assert.throws(() => validateClientBaseUrl('ftp://example.com/v1'));
  assert.throws(() => validateClientBaseUrl('not-a-url'));

  // Discover models from OpenAI-compatible payload
  await withMockFetch(
    async () =>
      jsonResponse({
        data: [{ id: 'gpt-4.1-mini' }, { id: 'deepseek-chat' }, { id: 'gpt-4.1-mini' }],
      }),
    async () => {
      const discovered = await discoverProviderModels({
        kind: 'openai-compat',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-test',
      });
      assert.equal(discovered.ok, true);
      assert.deepEqual(discovered.models, ['gpt-4.1-mini', 'deepseek-chat']);
    }
  );

  // Health check falls back to /chat/completions ping when /models returns 404
  const healthUrls: string[] = [];
  await withMockFetch(
    async (url) => {
      healthUrls.push(url);
      if (url.endsWith('/models')) {
        return jsonResponse({ error: 'Not Found' }, 404);
      }
      return jsonResponse({ choices: [{ message: { content: 'pong' } }] }, 200);
    },
    async () => {
      const report = await checkProviderHealth({
        kind: 'custom',
        baseUrl: 'https://gateway.example.com/v1',
        apiKey: 'sk-gw',
        model: 'auto',
      });
      assert.equal(report.ok, true);
      assert.deepEqual(healthUrls, [
        'https://gateway.example.com/v1/models',
        'https://gateway.example.com/v1/chat/completions',
      ]);
    }
  );
});

test('routeChatStreamRequest: streams reasoning_content, reasoning, and thinking content parts via onThinkingDelta', async () => {
  const tokens: string[] = [];
  const thinkingChunks: string[] = [];

  await withMockFetch(
    async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"Step 1. "}}]}\n\n',
        'data: {"choices":[{"delta":{"reasoning":"Step 2. "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":[{"type":"thinking","thinking":"Step 3."},{"type":"text","text":"Final "}]}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"answer."}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    async () => {
      const res = await routeChatStreamRequest({
        targets: [
          {
            providerId: 'r1',
            providerName: 'DeepSeek R1',
            kind: 'openai-compat',
            baseUrl: 'https://r1.example.com/v1',
            model: 'deepseek-reasoner',
            keys: [{ id: 'k1', apiKey: 'sk-r1' }],
          },
        ],
        messages: [{ role: 'user', content: 'Solve this' }],
        systemInstruction: 'System',
        agentMode: 'off',
        onToken: (t) => tokens.push(t),
        onThinkingDelta: (t) => thinkingChunks.push(t),
      });

      assert.equal(res.text, 'Final answer.');
      assert.equal(res.thinking, 'Step 1. Step 2. Step 3.');
      assert.deepEqual(tokens, ['Final ', 'answer.']);
      assert.deepEqual(thinkingChunks, ['Step 1. ', 'Step 2. ', 'Step 3.']);
    }
  );
});

test('routeChatStreamRequest: gracefully returns partial content on per-chunk idle timeout after tokens emit', async () => {
  let backupCalled = false;
  const tokens: string[] = [];

  await withMockFetch(
    async (url) => {
      if (url.includes('backup.example.com')) {
        backupCalled = true;
        return sseResponse(['data: {"choices":[{"delta":{"content":"Backup"}}]}\n\n']);
      }
      const encoder = new TextEncoder();
      let sent = false;
      const stallingStream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(
              encoder.encode('data: {"choices":[{"delta":{"content":"Partial answer"}}]}\n\n')
            );
            return;
          }
          // Stall forever on subsequent read
          return new Promise(() => {});
        },
      });
      return new Response(stallingStream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
    async () => {
      const res = await routeChatStreamRequest({
        targets: [
          {
            providerId: 'p1',
            providerName: 'Stalling Primary',
            kind: 'openai-compat',
            baseUrl: 'https://primary.example.com/v1',
            model: 'm1',
            keys: [{ id: 'k1', apiKey: 'sk-1' }],
          },
          {
            providerId: 'p2',
            providerName: 'Backup',
            kind: 'openai-compat',
            baseUrl: 'https://backup.example.com/v1',
            model: 'm2',
            keys: [{ id: 'k2', apiKey: 'sk-2' }],
          },
        ],
        messages: [{ role: 'user', content: 'Hi' }],
        systemInstruction: 'System',
        agentMode: 'off',
        onToken: (t) => tokens.push(t),
        idleTimeoutMs: 40,
      });

      assert.equal(res.text, 'Partial answer');
      assert.equal(res.partial, true);
      assert.equal(backupCalled, false);
      assert.deepEqual(tokens, ['Partial answer']);
    }
  );
});
