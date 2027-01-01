import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
// The real db defaults to server/data/costudy.db; tests point COSTUDY_DB elsewhere
const dbPath =
  process.env.COSTUDY_DB || join(here, 'data', 'costudy.db')
mkdirSync(dirname(dbPath), { recursive: true })

export const db = new DatabaseSync(dbPath)

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

-- 固定搭档关系（注册后绑定，持久）
CREATE TABLE IF NOT EXISTS partnerships (
  id INTEGER PRIMARY KEY,
  user_a INTEGER NOT NULL,
  user_b INTEGER,
  invite_code TEXT UNIQUE,
  status TEXT NOT NULL,            -- pending | active
  points INTEGER NOT NULL DEFAULT 1000,  -- 共享积分（初始仁慈给 1000）
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS materials (
  id INTEGER PRIMARY KEY,
  partnership_id INTEGER NOT NULL,
  owner_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  source_type TEXT NOT NULL,       -- link | text
  source_value TEXT NOT NULL,
  user_note TEXT,
  created_at TEXT NOT NULL
);

-- 章（父分组）。一份资料下面 1..N 个 chunk
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY,
  material_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 节（最小学习单位）。每个 piece 属于一个 chunk
CREATE TABLE IF NOT EXISTS pieces (
  id INTEGER PRIMARY KEY,
  material_id INTEGER NOT NULL,
  chunk_id INTEGER NOT NULL,
  seq INTEGER NOT NULL,            -- 全资料范围的顺序（用于解锁下一个）
  title TEXT NOT NULL,
  source_url TEXT,
  content_text TEXT,
  parse_status TEXT NOT NULL,      -- pending | parsed
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY,
  piece_id INTEGER NOT NULL,
  qjson TEXT NOT NULL
);

-- 进度按"固定搭档"维度记录；锁/可学/完成/跳过
CREATE TABLE IF NOT EXISTS progress (
  partnership_id INTEGER NOT NULL,
  piece_id INTEGER NOT NULL,
  state TEXT NOT NULL,             -- locked | available | done | skipped
  updated_at TEXT NOT NULL,
  PRIMARY KEY (partnership_id, piece_id)
);

-- 一局对局：A 邀请 → B 接受 → playing
CREATE TABLE IF NOT EXISTS play_sessions (
  id INTEGER PRIMARY KEY,
  partnership_id INTEGER NOT NULL,
  piece_id INTEGER NOT NULL,
  mode TEXT NOT NULL,              -- co_choice | asymmetric_choice
  status TEXT NOT NULL,            -- invited | playing | finished
  invited_by INTEGER NOT NULL,     -- 发起邀请的人
  cur_q INTEGER NOT NULL DEFAULT 0,        -- 不对称：本轮 4 题的起点（0,4,8,...）
  cur_revealed INTEGER NOT NULL DEFAULT 0,
  round_shuffle TEXT,              -- 不对称：本轮 4 答案的乱序映射 (JSON array)
  result_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS play_answers (
  session_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  q_index INTEGER NOT NULL,
  choice INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  PRIMARY KEY (session_id, user_id, q_index)
);

-- 跳过投票：一方申请 → 另一方同意，piece 标 skipped
CREATE TABLE IF NOT EXISTS skip_requests (
  partnership_id INTEGER NOT NULL,
  piece_id INTEGER NOT NULL,
  requester_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (partnership_id, piece_id)
);

-- 对局在线心跳：每次拉 GET /play/:sid 都更新；用来判定"搭档是否离开"
CREATE TABLE IF NOT EXISTS session_presence (
  session_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  last_seen TEXT NOT NULL,
  PRIMARY KEY (session_id, user_id)
);

-- 跨节"快进"申请：批准后中间所有节标 skipped，目标节变 available；扣搭档共享积分
CREATE TABLE IF NOT EXISTS jump_requests (
  id INTEGER PRIMARY KEY,
  partnership_id INTEGER NOT NULL UNIQUE,  -- 一对搭档同时只能有一个待批快进
  target_piece_id INTEGER NOT NULL,
  requester_id INTEGER NOT NULL,
  cost INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
`)

// Keep old dbs working: add new columns to existing tables (demo-level migration)
function tryExec(sql) {
  try { db.exec(sql) } catch { /* column already exists */ }
}
tryExec('ALTER TABLE play_sessions ADD COLUMN round_shuffle TEXT')
tryExec('ALTER TABLE partnerships ADD COLUMN points INTEGER NOT NULL DEFAULT 1000')
tryExec('ALTER TABLE play_sessions ADD COLUMN deadline_at TEXT')
tryExec('ALTER TABLE play_sessions ADD COLUMN buzz_uid TEXT')
tryExec('ALTER TABLE play_sessions ADD COLUMN buzz_wrong INTEGER NOT NULL DEFAULT 0')
tryExec('ALTER TABLE play_sessions ADD COLUMN next_uid TEXT')

// Rooms: two people meet on one chapter of a topic, now or at a booked time
db.exec(`
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL,                -- 4 digit room number, unique among rooms that are not closed
  topic_id TEXT NOT NULL,            -- preset id
  chapter INTEGER NOT NULL,          -- 0 based
  round INTEGER NOT NULL DEFAULT 0,  -- 0 based round inside the chapter
  starts_at TEXT,                    -- null means "now"
  host_id INTEGER NOT NULL,
  guest_id INTEGER,
  partnership_id INTEGER,            -- set when the second person sits down
  stage TEXT NOT NULL DEFAULT 'lobby', -- lobby | read | pick | duel | done | closed
  host_here TEXT, guest_here TEXT,   -- check-in time
  host_ready INTEGER NOT NULL DEFAULT 0, guest_ready INTEGER NOT NULL DEFAULT 0,
  host_pick INTEGER, guest_pick INTEGER, scene INTEGER,
  host_keep INTEGER NOT NULL DEFAULT 0, guest_keep INTEGER NOT NULL DEFAULT 0,
  session_id INTEGER,                -- current play session
  closed_reason TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reliability_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  room_id INTEGER,
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, room_id, reason)
);
`)
tryExec('ALTER TABLE users ADD COLUMN reliability INTEGER NOT NULL DEFAULT 100')
tryExec('ALTER TABLE users ADD COLUMN adult INTEGER NOT NULL DEFAULT 0')
tryExec("ALTER TABLE partnerships ADD COLUMN kind TEXT NOT NULL DEFAULT 'fixed'")

// Duel moves: each player's answers, hints and Next presses for one attempt at a round
db.exec(`
CREATE TABLE IF NOT EXISTS duel_events (
  room_id INTEGER NOT NULL,
  attempt TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  k TEXT NOT NULL,
  v TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (room_id, attempt, user_id, k)
);
`)
tryExec('ALTER TABLE rooms ADD COLUMN duel_n INTEGER NOT NULL DEFAULT 0')
tryExec('ALTER TABLE rooms ADD COLUMN fails INTEGER NOT NULL DEFAULT 0')
tryExec('ALTER TABLE rooms ADD COLUMN host_got TEXT')
tryExec('ALTER TABLE rooms ADD COLUMN guest_got TEXT')
tryExec('ALTER TABLE rooms ADD COLUMN host_end TEXT')
tryExec('ALTER TABLE rooms ADD COLUMN guest_end TEXT')
tryExec('ALTER TABLE rooms ADD COLUMN result TEXT')

// History: one row per finished duel attempt, kept after the room moves on
db.exec(`
CREATE TABLE IF NOT EXISTS round_log (
  id INTEGER PRIMARY KEY,
  room_id INTEGER NOT NULL,
  attempt TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  host_id INTEGER NOT NULL,
  guest_id INTEGER,
  host_got TEXT NOT NULL,            -- [[question index, 1 own | 2 rescued], ...]
  guest_got TEXT NOT NULL,
  host_score INTEGER, guest_score INTEGER,
  pass INTEGER NOT NULL,
  qs TEXT NOT NULL,                  -- [[stem, answer, explanation], ...] as played
  created_at TEXT NOT NULL,
  UNIQUE (room_id, attempt)
);
CREATE TABLE IF NOT EXISTS missed_done (
  user_id INTEGER NOT NULL,
  qkey TEXT NOT NULL,
  PRIMARY KEY (user_id, qkey)
);
`)

// Email sign-up: one account per address, pending codes kept hashed
tryExec('ALTER TABLE users ADD COLUMN email TEXT')
db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email) WHERE email IS NOT NULL;
CREATE TABLE IF NOT EXISTS email_codes (
  email TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  name TEXT,
  expires_at TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT NOT NULL,
  sends INTEGER NOT NULL DEFAULT 1,
  window_start TEXT NOT NULL
);`)

// People: friends are people you finished a round or agreed a time with; blocks and reports sit beside them
const hadFriends = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='friends'").get()
db.exec(`
CREATE TABLE IF NOT EXISTS friends (
  user_id INTEGER NOT NULL,
  other_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, other_id)      -- one row per direction
);
CREATE TABLE IF NOT EXISTS blocks (
  user_id INTEGER NOT NULL,
  other_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, other_id)
);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  other_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
`)
// Only when the table is new, so a deleted friend does not come back on restart
if (!hadFriends)
  db.exec(`
INSERT OR IGNORE INTO friends SELECT host_id, guest_id, MIN(created_at) FROM round_log WHERE guest_id IS NOT NULL GROUP BY host_id, guest_id;
INSERT OR IGNORE INTO friends SELECT guest_id, host_id, MIN(created_at) FROM round_log WHERE guest_id IS NOT NULL GROUP BY guest_id, host_id;
`)

// Plans: one person asks another to study a chapter, they agree on a time, and that books a room
db.exec(`
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY,
  from_id INTEGER NOT NULL,
  to_id INTEGER,                     -- null while a shared link has not been answered
  token TEXT UNIQUE,                 -- only for plans shared as a link
  topic_id TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  times TEXT NOT NULL,               -- JSON array of ISO times on offer
  turn_id INTEGER,                   -- who answers next; null while the link is open
  status TEXT NOT NULL DEFAULT 'open', -- open | agreed | declined | cancelled
  room_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS room_mail (
  room_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT,
  PRIMARY KEY (room_id, user_id)
);
`)
tryExec('ALTER TABLE users ADD COLUMN tz TEXT')
tryExec('ALTER TABLE rooms ADD COLUMN plan_id INTEGER') // set for rooms booked by a plan: never open to others

// Study time: spans (ms since epoch) in which both people were in the room
db.exec(`
CREATE TABLE IF NOT EXISTS study_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  room_id INTEGER NOT NULL,
  chapter INTEGER NOT NULL,
  start_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS study_user ON study_log(user_id, last_at);
`)
tryExec('ALTER TABLE rooms ADD COLUMN host_seen INTEGER')
tryExec('ALTER TABLE rooms ADD COLUMN guest_seen INTEGER')

// Study hour: seats saved for 8 PM on one topic, turned into rooms of two shortly before it starts.
// Watches: email me when someone opens a room on this chapter.
db.exec(`
CREATE TABLE IF NOT EXISTS hour_seats (
  user_id INTEGER NOT NULL,
  starts_at TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, starts_at)
);
CREATE TABLE IF NOT EXISTS watches (
  user_id INTEGER NOT NULL,
  topic_id TEXT NOT NULL,
  chapter INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  mailed_at TEXT,
  PRIMARY KEY (user_id, topic_id, chapter)
);
`)
tryExec('ALTER TABLE rooms ADD COLUMN friend INTEGER NOT NULL DEFAULT 0') // joined by room number only, never listed
tryExec('ALTER TABLE rooms ADD COLUMN hour INTEGER NOT NULL DEFAULT 0') // made by a study hour
tryExec('ALTER TABLE rooms ADD COLUMN strangers INTEGER NOT NULL DEFAULT 0') // met in a public room: whoever passes moves on
tryExec('ALTER TABLE round_log ADD COLUMN solo INTEGER NOT NULL DEFAULT 0') // strangers, and only one of them passed
tryExec('ALTER TABLE plans ADD COLUMN prev TEXT') // the single time that was turned down, if there was one
