CREATE TABLE scenes_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  image_blob_key TEXT,
  image_sha256 TEXT,
  gen_prompt TEXT,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO scenes_new (id, migration_id, source_id, idempotency_key, name, category, description, image_blob_key, image_sha256, gen_prompt, is_favorite, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, name, category, description, image_blob_key, image_sha256, gen_prompt, is_favorite, source_created_at FROM scenes;
--> statement-breakpoint
DROP TABLE scenes;
--> statement-breakpoint
ALTER TABLE scenes_new RENAME TO scenes;
--> statement-breakpoint
CREATE UNIQUE INDEX scenes_migration_source_uq ON scenes (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE photos_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  source_photo_key TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'daily',
  media_type TEXT NOT NULL DEFAULT 'photo',
  mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
  blob_key TEXT NOT NULL,
  blob_sha256 TEXT,
  thumb_blob_key TEXT,
  thumb_width INTEGER,
  trashed INTEGER NOT NULL DEFAULT 0,
  is_favorite INTEGER NOT NULL DEFAULT 0,
  is_cover INTEGER NOT NULL DEFAULT 0,
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO photos_new (id, migration_id, source_id, source_photo_key, idempotency_key, title, note, category, media_type, mime_type, blob_key, blob_sha256, thumb_blob_key, thumb_width, trashed, is_favorite, is_cover, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, source_photo_key, idempotency_key, title, note, category, media_type, mime_type, blob_key, blob_sha256, NULL, NULL, trashed, is_favorite, is_cover, source_created_at FROM photos;
--> statement-breakpoint
DROP TABLE photos;
--> statement-breakpoint
ALTER TABLE photos_new RENAME TO photos;
--> statement-breakpoint
CREATE UNIQUE INDEX photos_migration_source_uq ON photos (migration_id, source_id);
--> statement-breakpoint
CREATE UNIQUE INDEX photos_migration_photo_key_uq ON photos (migration_id, source_photo_key);
--> statement-breakpoint
CREATE TABLE id_map_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL,
  source_id INTEGER NOT NULL,
  target_id INTEGER,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending'
);
--> statement-breakpoint
INSERT INTO id_map_new (id, migration_id, domain, source_id, target_id, idempotency_key, status) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), domain, source_id, target_id, idempotency_key, status FROM id_map;
--> statement-breakpoint
DROP TABLE id_map;
--> statement-breakpoint
ALTER TABLE id_map_new RENAME TO id_map;
--> statement-breakpoint
CREATE UNIQUE INDEX id_map_migration_domain_source_uq ON id_map (migration_id, domain, source_id);
--> statement-breakpoint
CREATE TABLE character_profile_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  doc_json TEXT NOT NULL,
  doc_sha256 TEXT NOT NULL,
  source_updated_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO character_profile_new (id, migration_id, source_id, idempotency_key, doc_json, doc_sha256, source_updated_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, doc_json, doc_sha256, source_updated_at FROM character_profile;
--> statement-breakpoint
DROP TABLE character_profile;
--> statement-breakpoint
ALTER TABLE character_profile_new RENAME TO character_profile;
--> statement-breakpoint
CREATE UNIQUE INDEX character_profile_migration_source_uq ON character_profile (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE character_memories_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  category TEXT NOT NULL,
  text TEXT NOT NULL,
  source_updated_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO character_memories_new (id, migration_id, source_id, idempotency_key, category, text, source_updated_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, category, text, source_updated_at FROM character_memories;
--> statement-breakpoint
DROP TABLE character_memories;
--> statement-breakpoint
ALTER TABLE character_memories_new RENAME TO character_memories;
--> statement-breakpoint
CREATE UNIQUE INDEX character_memories_migration_source_uq ON character_memories (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE character_history_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  location TEXT NOT NULL,
  mood TEXT NOT NULL,
  activity TEXT NOT NULL,
  outfit TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO character_history_new (id, migration_id, source_id, idempotency_key, location, mood, activity, outfit, note, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, location, mood, activity, outfit, note, source_created_at FROM character_history;
--> statement-breakpoint
DROP TABLE character_history;
--> statement-breakpoint
ALTER TABLE character_history_new RENAME TO character_history;
--> statement-breakpoint
CREATE UNIQUE INDEX character_history_migration_source_uq ON character_history (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE character_ref_images_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  blob_key TEXT,
  asset_key TEXT,
  caption TEXT NOT NULL,
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO character_ref_images_new (id, migration_id, source_id, idempotency_key, scope, kind, blob_key, asset_key, caption, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, scope, kind, blob_key, asset_key, caption, source_created_at FROM character_ref_images;
--> statement-breakpoint
DROP TABLE character_ref_images;
--> statement-breakpoint
ALTER TABLE character_ref_images_new RENAME TO character_ref_images;
--> statement-breakpoint
CREATE UNIQUE INDEX character_ref_images_migration_source_uq ON character_ref_images (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE outfits_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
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
INSERT INTO outfits_new (id, migration_id, source_id, idempotency_key, name, pieces, occasion, note, photos_json, photo_blob_key, photo_sha256, is_current, is_favorite, praised, is_default, gen_prompt, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, name, pieces, occasion, note, photos_json, photo_blob_key, photo_sha256, is_current, is_favorite, praised, is_default, gen_prompt, source_created_at FROM outfits;
--> statement-breakpoint
DROP TABLE outfits;
--> statement-breakpoint
ALTER TABLE outfits_new RENAME TO outfits;
--> statement-breakpoint
CREATE UNIQUE INDEX outfits_migration_source_uq ON outfits (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE wardrobe_library_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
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
INSERT INTO wardrobe_library_new (id, migration_id, source_id, idempotency_key, type, name, note, tags_json, blob_key, blob_sha256, gen_prompt, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, type, name, note, tags_json, blob_key, blob_sha256, gen_prompt, source_created_at FROM wardrobe_library;
--> statement-breakpoint
DROP TABLE wardrobe_library;
--> statement-breakpoint
ALTER TABLE wardrobe_library_new RENAME TO wardrobe_library;
--> statement-breakpoint
CREATE UNIQUE INDEX wardrobe_library_migration_source_uq ON wardrobe_library (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE stories_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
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
INSERT INTO stories_new (id, migration_id, source_id, idempotency_key, title, scene, time, outfit, mood, setting, opening, preferences, tags_json, status, is_favorite, open_count, last_opened_at, side_chat_title, source_created_at, source_updated_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, title, scene, time, outfit, mood, setting, opening, preferences, tags_json, status, is_favorite, open_count, last_opened_at, side_chat_title, source_created_at, source_updated_at FROM stories;
--> statement-breakpoint
DROP TABLE stories;
--> statement-breakpoint
ALTER TABLE stories_new RENAME TO stories;
--> statement-breakpoint
CREATE UNIQUE INDEX stories_migration_source_uq ON stories (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE voices_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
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
INSERT INTO voices_new (id, migration_id, source_id, idempotency_key, title, author, description, ref_id, sample_key, sample_sha256, tags_json, like_count, task_count, is_current, service, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, title, author, description, ref_id, sample_key, sample_sha256, tags_json, like_count, task_count, is_current, service, source_created_at FROM voices;
--> statement-breakpoint
DROP TABLE voices;
--> statement-breakpoint
ALTER TABLE voices_new RENAME TO voices;
--> statement-breakpoint
CREATE UNIQUE INDEX voices_migration_source_uq ON voices (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE voice_settings_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  params_json TEXT NOT NULL,
  source_settings_sha256 TEXT NOT NULL,
  source_text_length INTEGER NOT NULL DEFAULT 0,
  synced_at INTEGER NOT NULL,
  synced_ref_id TEXT NOT NULL DEFAULT '',
  seeded_services INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
INSERT INTO voice_settings_new (id, migration_id, source_id, idempotency_key, params_json, source_settings_sha256, source_text_length, synced_at, synced_ref_id, seeded_services) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, params_json, source_settings_sha256, source_text_length, synced_at, synced_ref_id, seeded_services FROM voice_settings;
--> statement-breakpoint
DROP TABLE voice_settings;
--> statement-breakpoint
ALTER TABLE voice_settings_new RENAME TO voice_settings;
--> statement-breakpoint
CREATE UNIQUE INDEX voice_settings_migration_source_uq ON voice_settings (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE voice_presets_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  params_json TEXT NOT NULL DEFAULT '{}',
  voice_source_id INTEGER,
  voice_title TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO voice_presets_new (id, migration_id, source_id, idempotency_key, name, params_json, voice_source_id, voice_title, text, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, name, params_json, voice_source_id, voice_title, text, source_created_at FROM voice_presets;
--> statement-breakpoint
DROP TABLE voice_presets;
--> statement-breakpoint
ALTER TABLE voice_presets_new RENAME TO voice_presets;
--> statement-breakpoint
CREATE UNIQUE INDEX voice_presets_migration_source_uq ON voice_presets (migration_id, source_id);
--> statement-breakpoint
CREATE TABLE voice_clips_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  migration_id TEXT NOT NULL DEFAULT '',
  source_id INTEGER NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  voice_source_id INTEGER,
  voice_target_id INTEGER,
  voice_title TEXT NOT NULL DEFAULT '',
  ref_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  text_sha256 TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT '',
  blob_key TEXT,
  blob_sha256 TEXT,
  format TEXT NOT NULL DEFAULT '',
  http_status INTEGER,
  duration_sec REAL,
  size_bytes INTEGER,
  error TEXT NOT NULL DEFAULT '',
  service TEXT NOT NULL DEFAULT 'fish',
  source_created_at INTEGER NOT NULL
);
--> statement-breakpoint
INSERT INTO voice_clips_new (id, migration_id, source_id, idempotency_key, voice_source_id, voice_target_id, voice_title, ref_id, model, text, text_sha256, status, blob_key, blob_sha256, format, http_status, duration_sec, size_bytes, error, service, source_created_at) SELECT id, substr(idempotency_key, 1, instr(idempotency_key, ':') - 1), source_id, idempotency_key, voice_source_id, voice_target_id, voice_title, ref_id, model, text, text_sha256, status, blob_key, blob_sha256, format, http_status, duration_sec, size_bytes, error, service, source_created_at FROM voice_clips;
--> statement-breakpoint
DROP TABLE voice_clips;
--> statement-breakpoint
ALTER TABLE voice_clips_new RENAME TO voice_clips;
--> statement-breakpoint
CREATE UNIQUE INDEX voice_clips_migration_source_uq ON voice_clips (migration_id, source_id);
