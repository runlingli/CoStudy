// Preset study packs: ready-made materials with questions written in advance,
// so a new pair can start playing right away without any AI key.
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { db } from './db.js'
import { now } from './lib.js'

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'presets')

export function loadPresets() {
  return readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(DIR, f), 'utf8')))
}

export function listPresets() {
  return loadPresets().map((p) => ({
    id: p.id,
    title: p.title,
    description: p.description,
    pieces: p.chunks.reduce((n, c) => n + c.pieces.length, 0),
  }))
}

// Copy a preset into this partnership as a normal material whose pieces are already parsed
export function importPreset(presetId, partnershipId, ownerId) {
  const p = loadPresets().find((x) => x.id === presetId)
  if (!p) return null
  let materialId
  db.exec('BEGIN')
  try {
    materialId = db
      .prepare(
        'INSERT INTO materials(partnership_id,owner_id,title,source_type,source_value,user_note,created_at) VALUES(?,?,?,?,?,?,?)',
      )
      .run(partnershipId, ownerId, p.title, 'text', `preset:${p.id}`, p.description || '', now()).lastInsertRowid
    let seq = 1
    p.chunks.forEach((ch, ci) => {
      const chunkId = db
        .prepare('INSERT INTO chunks(material_id,seq,title,created_at) VALUES(?,?,?,?)')
        .run(materialId, ci + 1, ch.title, now()).lastInsertRowid
      for (const pc of ch.pieces) {
        const pieceId = db
          .prepare(
            'INSERT INTO pieces(material_id,chunk_id,seq,title,source_url,content_text,parse_status,created_at) VALUES(?,?,?,?,?,?,?,?)',
          )
          .run(materialId, chunkId, seq, pc.title, null, pc.content_text, 'parsed', now()).lastInsertRowid
        for (const q of pc.questions)
          db.prepare('INSERT INTO questions(piece_id,qjson) VALUES(?,?)').run(pieceId, JSON.stringify(q))
        db.prepare('INSERT INTO progress(partnership_id,piece_id,state,updated_at) VALUES(?,?,?,?)').run(
          partnershipId,
          pieceId,
          seq === 1 ? 'available' : 'locked',
          now(),
        )
        seq++
      }
    })
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return materialId
}
