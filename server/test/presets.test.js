import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.COSTUDY_DB = join(mkdtempSync(join(tmpdir(), 'costudy-')), 'test.db')
const { db } = await import('../db.js')
const { listPresets, loadPresets, importPreset } = await import('../presets.js')

test('every preset question is well formed', () => {
  for (const p of loadPresets()) {
    assert.ok(p.id && p.title && p.chunks.length, p.id)
    for (const ch of p.chunks)
      for (const pc of ch.pieces) {
        assert.ok(pc.content_text.length > 100, pc.title)
        assert.ok(pc.questions.length >= 3, pc.title)
        for (const q of pc.questions) {
          assert.equal(q.options.length, 4, q.stem)
          assert.ok(Number.isInteger(q.answer) && q.answer >= 0 && q.answer <= 3, q.stem)
        }
      }
  }
})

test('importing a preset creates parsed pieces with questions and unlocks only the first', () => {
  const [first] = listPresets()
  const id = importPreset(first.id, 7, 1)
  const pieces = db.prepare('SELECT id, seq, parse_status FROM pieces WHERE material_id=? ORDER BY seq').all(id)
  assert.equal(pieces.length, first.pieces)
  assert.ok(pieces.every((p) => p.parse_status === 'parsed'))
  const states = pieces.map((p) => db.prepare('SELECT state FROM progress WHERE partnership_id=7 AND piece_id=?').get(p.id).state)
  assert.deepEqual(states, ['available', ...Array(pieces.length - 1).fill('locked')])
  assert.ok(db.prepare('SELECT COUNT(*) n FROM questions WHERE piece_id=?').get(pieces[0].id).n >= 3)
  assert.equal(importPreset('no-such-pack', 7, 1), null)
})
