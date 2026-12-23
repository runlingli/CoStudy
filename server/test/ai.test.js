import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { generateQuestions, parseQuestions, providerConfig } from '../ai.js'

const QUESTIONS = [
  { stem: 'What does a hash table give on average?', options: ['O(n)', 'O(1)', 'O(log n)', 'O(n^2)'], answer: 1, explanation: 'Buckets.' },
  { stem: 'Bad item', options: ['only two', 'options'], answer: 0 },
]
const CONTENT = 'A hash table maps keys to buckets with a hash function, so lookups take constant time on average.'

// A local stand-in for the provider APIs, so tests never call a paid service
function mockServer(handler) {
  return new Promise((resolve) => {
    const seen = []
    const srv = http.createServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        seen.push({ url: req.url, headers: req.headers, body: JSON.parse(body || '{}') })
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify(handler(req.url)))
      })
    })
    srv.listen(0, '127.0.0.1', () => resolve({ srv, seen, base: `http://127.0.0.1:${srv.address().port}` }))
  })
}

test('parseQuestions keeps only well-formed items, also inside a code fence', () => {
  const qs = parseQuestions('```json\n' + JSON.stringify(QUESTIONS) + '\n```')
  assert.equal(qs.length, 1)
  assert.equal(qs[0].answer, 1)
  assert.equal(parseQuestions('no json here'), null)
})

test('provider defaults and the COSTUDY_AI=off shortcut', () => {
  assert.equal(providerConfig({}).provider, 'claude-cli')
  assert.equal(providerConfig({ COSTUDY_AI: 'off', COSTUDY_AI_PROVIDER: 'openai' }).provider, 'off')
  assert.equal(providerConfig({ COSTUDY_AI_PROVIDER: 'ollama', COSTUDY_AI_MODEL: 'llama3' }).model, 'llama3')
})

test('off and short content return null without any request', async () => {
  assert.equal(await generateQuestions('t', CONTENT, 2, { COSTUDY_AI_PROVIDER: 'off' }), null)
  assert.equal(await generateQuestions('t', 'too short', 2, { COSTUDY_AI_PROVIDER: 'openai', COSTUDY_AI_BASE_URL: 'http://127.0.0.1:9' }), null)
})

test('openai compatible provider sends the key and parses the answer', async () => {
  const { srv, seen, base } = await mockServer(() => ({ choices: [{ message: { content: JSON.stringify(QUESTIONS) } }] }))
  try {
    const qs = await generateQuestions('Hash tables', CONTENT, 2, { COSTUDY_AI_PROVIDER: 'openai', OPENAI_API_KEY: 'k1', COSTUDY_AI_BASE_URL: base })
    assert.equal(qs.length, 1)
    assert.equal(seen[0].url, '/chat/completions')
    assert.equal(seen[0].headers.authorization, 'Bearer k1')
    assert.match(seen[0].body.messages[0].content, /Hash tables/)
  } finally {
    srv.close()
  }
})

test('anthropic provider uses the messages format', async () => {
  const { srv, seen, base } = await mockServer(() => ({ content: [{ type: 'text', text: JSON.stringify(QUESTIONS) }] }))
  try {
    const qs = await generateQuestions('Hash tables', CONTENT, 2, { COSTUDY_AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k2', COSTUDY_AI_BASE_URL: base })
    assert.equal(qs.length, 1)
    assert.equal(seen[0].url, '/v1/messages')
    assert.equal(seen[0].headers['x-api-key'], 'k2')
  } finally {
    srv.close()
  }
})

test('ollama provider needs no key', async () => {
  const { srv, seen, base } = await mockServer(() => ({ message: { content: JSON.stringify(QUESTIONS) } }))
  try {
    const qs = await generateQuestions('Hash tables', CONTENT, 2, { COSTUDY_AI_PROVIDER: 'ollama', OLLAMA_URL: base })
    assert.equal(qs.length, 1)
    assert.equal(seen[0].url, '/api/chat')
    assert.equal(seen[0].body.stream, false)
  } finally {
    srv.close()
  }
})

test('missing key or a failing server falls back to null', async () => {
  assert.equal(await generateQuestions('t', CONTENT, 2, { COSTUDY_AI_PROVIDER: 'anthropic' }), null)
  const { srv, base } = await mockServer(() => ({ error: 'boom' }))
  try {
    assert.equal(await generateQuestions('t', CONTENT, 2, { COSTUDY_AI_PROVIDER: 'ollama', OLLAMA_URL: base }), null)
  } finally {
    srv.close()
  }
})
