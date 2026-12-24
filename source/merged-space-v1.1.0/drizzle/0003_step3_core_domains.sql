CREATE TABLE character_profile (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  doc_json TEXT NOT NULL,
  doc_sha256 TEXT NOT NULL,
  source_updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE character_memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  text TEXT NOT NULL,
  source_updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE character_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  location TEXT NOT NULL,
  mood TEXT NOT NULL,
  activity TEXT NOT NULL,
  outfit TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE character_ref_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  blob_key TEXT,
  asset_key TEXT,
  caption TEXT NOT NULL,
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE outfits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pieces TEXT NOT NULL DEFAULT '',
  occasion TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  photos_json TEXT NOT NULL DEFAULT '[]',
  photo_blob_key TEXT,
  photo_sha256 TEXT,
  is_current INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  praised INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  gen_prompt TEXT,
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE wardrobe_library (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  blob_key TEXT,
  blob_sha256 TEXT,
  gen_prompt TEXT,
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  scene TEXT NOT NULL DEFAULT '',
  time TEXT NOT NULL DEFAULT '',
  outfit TEXT NOT NULL DEFAULT '',
  mood TEXT NOT NULL DEFAULT '',
  setting TEXT NOT NULL DEFAULT '',
  opening TEXT NOT NULL DEFAULT '',
  preferences TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'ready',
  is_favorite INTEGER NOT NULL DEFAULT 0,
  open_count INTEGER NOT NULL DEFAULT 0,
  last_opened_at TEXT,
  side_chat_title TEXT,
  source_created_at INTEGER NOT NULL,
  source_updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE voices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  ref_id TEXT NOT NULL DEFAULT '',
  sample_key TEXT,
  sample_sha256 TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]',
  like_count INTEGER NOT NULL DEFAULT 0,
  task_count INTEGER NOT NULL DEFAULT 0,
  is_current INTEGER NOT NULL DEFAULT 0,
  service TEXT NOT NULL DEFAULT 'fish',
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE voice_settings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  params_json TEXT NOT NULL,
  source_settings_sha256 TEXT NOT NULL,
  source_text_length INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER NOT NULL,
  synced_ref_id TEXT NOT NULL DEFAULT '',
  seeded_services INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE voice_presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id INTEGER NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  params_json TEXT NOT NULL DEFAULT '{}',
  voice_source_id INTEGER,
  voice_title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  source_created_at INTEGER NOT NULL
);
