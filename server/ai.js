// Question generation with a pluggable AI provider.
//
// Pick the provider with COSTUDY_AI_PROVIDER:
//   claude-cli  local Claude Code CLI (`claude -p`), uses your own Claude login (default)
//   anthropic   Anthropic Messages API, needs ANTHROPIC_API_KEY
//   openai      OpenAI Chat Completions, needs OPENAI_API_KEY
//   openrouter  OpenRouter (OpenAI compatible), needs OPENROUTER_API_KEY
//   ollama      a local Ollama server, free, no key (OLLAMA_URL, default http://127.0.0.1:11434)
//   off         no AI, the caller falls back to placeholder questions
// COSTUDY_AI_MODEL overrides the default model of the chosen provider.
// COSTUDY_AI_BASE_URL overrides the API base URL (any OpenAI compatible server works with provider openai).
// COSTUDY_AI=off is still honored as a shortcut for provider off.

import { spawn } from 'node:child_process'

const DEFAULT_MODELS = {
  'claude-cli': 'haiku',
  anthropic: 'claude-haiku-5-5',
  openai: 'gpt-5-mini',
  openrouter: 'anthropic/claude-haiku-5-5',
  ollama: 'qwen3:8b',
}
const TIMEOUT_MS = 180000

export function providerConfig(env = process.env) {
  let provider = (env.COSTUDY_AI_PROVIDER || 'claude-cli').toLowerCase()
  if (env.COSTUDY_AI === 'off') provider = 'off'
  const model = env.COSTUDY_AI_MODEL || DEFAULT_MODELS[provider] || ''
  return { provider, model, env }
}

export function buildPrompt(title, contentText, count) {
  return `你是一个学习题出题助手。根据下面的"学习内容"，出 ${count} 道单选题。
要求：
- **题目顺序必须严格按原文顺序**：第 1 题考查正文最早的内容（开头/第一段），第 2 题往后推一段，依此类推；最后一题考查正文末尾。
- **不要跳跃**：相邻两题在原文中应来自相邻或邻近段落，不要绕回前面，也不要大跨度跳到后面。把内容均匀切成 ${count} 份，每题对应一份。
- 每题恰好 4 个选项；answer 是正确选项的下标（0-3 的整数）。
- 题目必须真实考查内容里写到的东西，不要编造、不要重复、不要凑数。
- 仅输出严格的 JSON 数组，不要 markdown 代码块、不要解释、不要前后文字。

【小节标题】${title}
【学习内容】
${contentText.slice(0, 12000)}

JSON 结构示例：
[
  {"stem":"…?","options":["A","B","C","D"],"answer":0,"explanation":"为什么对"}
]`
}

// Keep only well-formed questions from whatever the model returned
export function validateAiQuestions(arr) {
  if (!Array.isArray(arr)) return null
  const out = []
  for (const q of arr) {
    if (typeof q?.stem !== 'string') continue
    if (!Array.isArray(q.options) || q.options.length !== 4) continue
    if (!q.options.every((x) => typeof x === 'string' && x.length > 0)) continue
    const a = Number(q.answer)
    if (!Number.isInteger(a) || a < 0 || a > 3) continue
    out.push({
      stem: q.stem,
      options: q.options,
      answer: a,
      explanation:
        typeof q.explanation === 'string' ? q.explanation.slice(0, 500) : '',
    })
  }
  return out.length ? out : null
}

export function extractJsonArray(text) {
  if (!text) return null
  let s = text.trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) s = fence[1].trim()
  const m = s.match(/\[\s*\{[\s\S]*\}\s*\]/)
  return m ? m[0] : null
}

export function parseQuestions(text) {
  const arr = extractJsonArray(text)
  if (!arr) return null
  try {
    return validateAiQuestions(JSON.parse(arr))
  } catch {
    return null
  }
}

async function postJson(url, headers, body) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`)
    return JSON.parse(text)
  } finally {
    clearTimeout(timer)
  }
}

// Each provider returns the model's raw text answer, or throws
const PROVIDERS = {
  async anthropic(prompt, { model, env }) {
    const key = env.ANTHROPIC_API_KEY
    if (!key) throw new Error('ANTHROPIC_API_KEY is not set')
    const base = env.COSTUDY_AI_BASE_URL || 'https://api.anthropic.com'
    const r = await postJson(
      `${base}/v1/messages`,
      { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      { model, max_tokens: 4096, messages: [{ role: 'user', content: prompt }] },
    )
    return (r.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('')
  },

  async openai(prompt, { model, env }) {
    const key = env.OPENAI_API_KEY
    const base = env.COSTUDY_AI_BASE_URL || 'https://api.openai.com/v1'
    if (!key && !env.COSTUDY_AI_BASE_URL) throw new Error('OPENAI_API_KEY is not set')
    return chatCompletion(base, key, model, prompt)
  },

  async openrouter(prompt, { model, env }) {
    const key = env.OPENROUTER_API_KEY
    if (!key) throw new Error('OPENROUTER_API_KEY is not set')
    const base = env.COSTUDY_AI_BASE_URL || 'https://openrouter.ai/api/v1'
    return chatCompletion(base, key, model, prompt)
  },

  async ollama(prompt, { model, env }) {
    const base = env.OLLAMA_URL || env.COSTUDY_AI_BASE_URL || 'http://127.0.0.1:11434'
    const r = await postJson(`${base}/api/chat`, {}, {
      model,
      stream: false,
      messages: [{ role: 'user', content: prompt }],
    })
    return r.message?.content || ''
  },

  'claude-cli': (prompt, { model }) => claudeCli(prompt, model),
}

async function chatCompletion(base, key, model, prompt) {
  const r = await postJson(
    `${base}/chat/completions`,
    key ? { authorization: `Bearer ${key}` } : {},
    { model, messages: [{ role: 'user', content: prompt }] },
  )
  return r.choices?.[0]?.message?.content || ''
}

function claudeCli(prompt, model) {
  return new Promise((resolve, reject) => {
    let proc
    try {
      proc = spawn(
        'claude',
        ['-p', '--output-format', 'json', '--model', model, '--no-session-persistence'],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      )
    } catch (e) {
      return reject(e)
    }
    const out = []
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGTERM')
      } catch {}
    }, TIMEOUT_MS)
    // Collect Buffers and decode once, so multi-byte UTF-8 characters split across chunks stay intact
    proc.stdout.on('data', (d) => out.push(d))
    proc.on('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    proc.on('exit', () => {
      clearTimeout(timer)
      try {
        const outer = JSON.parse(Buffer.concat(out).toString('utf8'))
        if (outer.is_error) return reject(new Error(String(outer.result).slice(0, 200)))
        resolve(typeof outer.result === 'string' ? outer.result : '')
      } catch (e) {
        reject(e)
      }
    })
    proc.stdin.write(prompt)
    proc.stdin.end()
  })
}

// Returns validated questions, or null so the caller can fall back to placeholders
export async function generateQuestions(title, contentText, count, env = process.env) {
  const cfg = providerConfig(env)
  if (cfg.provider === 'off') return null
  if (!contentText || contentText.trim().length < 30) return null
  const run = PROVIDERS[cfg.provider]
  if (!run) {
    console.error(`[ai] unknown provider "${cfg.provider}"`)
    return null
  }
  try {
    const text = await run(buildPrompt(title, contentText, count), cfg)
    const qs = parseQuestions(text)
    if (qs) console.log(`[ai] ${cfg.provider}/${cfg.model} "${title}" → ${qs.length} questions`)
    else console.error(`[ai] ${cfg.provider} returned no valid questions:`, text.slice(0, 200))
    return qs
  } catch (e) {
    console.error(`[ai] ${cfg.provider} failed:`, e.message)
    return null
  }
}
