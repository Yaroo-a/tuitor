-- AI Tutor SQLite schema — migration 0001 (initial schema).
--
-- Conventions:
-- 1. Schema versioning: managed via `PRAGMA user_version`. The migration runner
--    (STORE-01) reads `PRAGMA user_version`, executes each migration with
--    `version > current` in ascending order inside a transaction, and updates
--    `PRAGMA user_version = <version>` upon success.
-- 2. Foreign keys: SQLite disables foreign key enforcement by default on every
--    new connection. Callers MUST execute `PRAGMA foreign_keys = ON;` outside
--    transactions immediately after opening the database.
-- 3. Timestamps: all timestamp columns store ISO-8601 UTC TEXT in canonical
--    24-char format `YYYY-MM-DDTHH:MM:SS.SSSZ` (matching JS `Date.toISOString()`
--    and SQLite `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`). Enforced strictly by
--    `length(col) = 24` and a character-class GLOB (rejects missing ms, offsets,
--    and malformed suffixes like `+02:00Z`). Fixed-width UTC makes
--    lexicographical ordering match chronological ordering.
-- 4. Booleans: stored as `INTEGER` constrained to `IN (0, 1)`.
-- 5. JSON columns: stored as `TEXT` with `json_valid(...)` (and `json_type(...)`
--    where the top-level container shape is fixed).
-- 6. Tables: all regular tables use `STRICT`. `materials_fts` is a virtual FTS5
--    table (virtual tables cannot be `STRICT`).
-- 7. FTS5 upserts: `INSERT OR REPLACE` / `REPLACE INTO` on `materials` is
--    FORBIDDEN because SQLite does not fire `AFTER DELETE` triggers for
--    implicit conflict-replacement deletes unless `PRAGMA recursive_triggers = ON`,
--    leaving stale/ghost rows in `materials_fts`. Always use
--    `INSERT INTO materials (...) VALUES (...) ON CONFLICT (...) DO UPDATE SET ...`.
--    To rebuild or verify the index:
--      INSERT INTO materials_fts(materials_fts, rank) VALUES('integrity-check', 1);
--      INSERT INTO materials_fts(materials_fts) VALUES('rebuild');
-- 8. FTS5 tokenizer: `unicode61 remove_diacritics 2` folds case for UTF-8
--    Cyrillic and Latin, and does NOT map Ukrainian `й`/`ї`/`ґ` to `и`/`і`/`г`
--    (which is correct for Ukrainian). There is no stemming; prefix queries
--    (e.g. `term*`) work to cover Ukrainian inflection.
-- 9. FSRS defaults/thresholds (desired retention 0.9, fading < 0.85, mastered
--    understanding >= 80, propagation streak = 3) live in app config (QUESTIONS
--    item 1), never hardcoded in the database schema.

-- ---------------------------------------------------------------------------
-- 1. Courses (registered from app config; no hardcoded names or URLs)
-- ---------------------------------------------------------------------------
CREATE TABLE courses (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  moodle_course_id TEXT,
  syllabus_rel_path TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    )
) STRICT;

-- ---------------------------------------------------------------------------
-- 2. Materials (files and per-page slide entries in <library>/<course>/)
--    `kind` matches shared `MaterialKind` in `packages/contracts/src/material.ts`.
-- ---------------------------------------------------------------------------
CREATE TABLE materials (
  id INTEGER PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  kind TEXT NOT NULL
    CHECK (kind IN ('slide', 'transcript', 'assignment', 'note', 'syllabus', 'other')),
  rel_path TEXT NOT NULL,
  page_number INTEGER CHECK (page_number IS NULL OR page_number >= 1),
  title TEXT NOT NULL,
  content_text TEXT NOT NULL DEFAULT '',
  source_url TEXT,
  sha256 TEXT,
  transcript_status TEXT
    CHECK (
      transcript_status IS NULL
      OR transcript_status IN ('manual', 'auto', 'missing', 'reconciled')
    ),
  metadata_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(metadata_json) AND json_type(metadata_json) = 'object'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    )
) STRICT;

-- Separate partial unique indexes because NULL != NULL in SQLite UNIQUE constraints.
CREATE UNIQUE INDEX idx_materials_unique_doc
  ON materials (course_id, rel_path)
  WHERE page_number IS NULL;

CREATE UNIQUE INDEX idx_materials_unique_page
  ON materials (course_id, rel_path, page_number)
  WHERE page_number IS NOT NULL;

CREATE INDEX idx_materials_course_kind
  ON materials (course_id, kind);

-- ---------------------------------------------------------------------------
-- 3. FTS5 external-content index over materials(title, content_text)
--    IMPORTANT: `materials_au` fires on ANY update (including `id` changes).
--    Upserts on `materials` MUST use `INSERT ... ON CONFLICT DO UPDATE`;
--    `INSERT OR REPLACE` / `REPLACE INTO` is forbidden (skips delete triggers
--    without `PRAGMA recursive_triggers = ON` and corrupts the FTS index).
-- ---------------------------------------------------------------------------
CREATE VIRTUAL TABLE materials_fts USING fts5(
  title,
  content_text,
  content='materials',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER materials_ai AFTER INSERT ON materials BEGIN
  INSERT INTO materials_fts(rowid, title, content_text)
  VALUES (new.id, new.title, new.content_text);
END;

CREATE TRIGGER materials_ad AFTER DELETE ON materials BEGIN
  INSERT INTO materials_fts(materials_fts, rowid, title, content_text)
  VALUES ('delete', old.id, old.title, old.content_text);
END;

CREATE TRIGGER materials_au AFTER UPDATE ON materials BEGIN
  INSERT INTO materials_fts(materials_fts, rowid, title, content_text)
  VALUES ('delete', old.id, old.title, old.content_text);
  INSERT INTO materials_fts(rowid, title, content_text)
  VALUES (new.id, new.title, new.content_text);
END;

-- ---------------------------------------------------------------------------
-- 4. Concepts (mirrors <library>/<course>/concepts.json)
-- ---------------------------------------------------------------------------
CREATE TABLE concepts (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'learning', 'mastered', 'fading')),
  understanding REAL NOT NULL DEFAULT 0
    CHECK (understanding >= 0 AND understanding <= 100),
  manual_override TEXT
    CHECK (manual_override IS NULL OR manual_override IN ('skip', 'deepen')),
  sources_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(sources_json) AND json_type(sources_json) = 'array'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  PRIMARY KEY (course_id, id)
) STRICT;

CREATE INDEX idx_concepts_course_status
  ON concepts (course_id, status);

-- ---------------------------------------------------------------------------
-- 5. Concept edges (prerequisite graph; full cycle detection lives in LEARN-01)
-- ---------------------------------------------------------------------------
CREATE TABLE concept_edges (
  course_id TEXT NOT NULL,
  concept_id TEXT NOT NULL,
  prerequisite_id TEXT NOT NULL,
  relation TEXT NOT NULL DEFAULT 'prerequisite'
    CHECK (relation IN ('prerequisite', 'related')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  PRIMARY KEY (course_id, concept_id, prerequisite_id),
  CHECK (concept_id <> prerequisite_id),
  FOREIGN KEY (course_id, concept_id) REFERENCES concepts(course_id, id) ON DELETE CASCADE,
  FOREIGN KEY (course_id, prerequisite_id) REFERENCES concepts(course_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_concept_edges_prereq
  ON concept_edges (course_id, prerequisite_id);

-- ---------------------------------------------------------------------------
-- 6. Deadlines & exam dates (Moodle takes priority; manual complements it)
--    Mapping with MCP `IsoDate` (`YYYY-MM-DD` in `mcp.ts`):
--    - DB -> MCP: take the UTC calendar prefix `due_at.slice(0, 10)`.
--    - MCP -> DB (date-only input): default to end-of-day UTC
--      `${date}T23:59:59.000Z`, preserving an existing Moodle timestamp when
--      matching an already-synced deadline.
-- ---------------------------------------------------------------------------
CREATE TABLE deadlines (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  kind TEXT NOT NULL
    CHECK (kind IN ('assignment', 'midterm', 'final', 'quiz', 'other')),
  source TEXT NOT NULL
    CHECK (source IN ('moodle', 'manual')),
  external_id TEXT,
  due_at TEXT NOT NULL
    CHECK (
      length(due_at) = 24
      AND due_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    )
) STRICT;

CREATE UNIQUE INDEX idx_deadlines_external
  ON deadlines (course_id, source, external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX idx_deadlines_course_due
  ON deadlines (course_id, due_at);

CREATE INDEX idx_deadlines_due
  ON deadlines (due_at);

-- ---------------------------------------------------------------------------
-- 7. Course plan header (mirrors <library>/<course>/plan.json)
-- ---------------------------------------------------------------------------
CREATE TABLE course_plan (
  course_id TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  plan_rel_path TEXT,
  last_synced_at TEXT
    CHECK (
      last_synced_at IS NULL
      OR (
        length(last_synced_at) = 24
        AND last_synced_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
      )
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    )
) STRICT;

-- ---------------------------------------------------------------------------
-- 8. Plan items (topics -> lessons hierarchy, status, lock flag)
--    Invariant enforced by PLAN-01: completed items (`status = 'done'`) are
--    marked `locked = 1` and cannot be altered by plan regeneration/update.
-- ---------------------------------------------------------------------------
CREATE TABLE plan_items (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES course_plan(course_id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES plan_items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('topic', 'lesson')),
  title TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position >= 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('done', 'skipped', 'pending')),
  locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
  deadline_id TEXT REFERENCES deadlines(id) ON DELETE SET NULL,
  concept_ids_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(concept_ids_json) AND json_type(concept_ids_json) = 'array'),
  material_refs_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(material_refs_json) AND json_type(material_refs_json) = 'array'),
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    )
) STRICT;

CREATE INDEX idx_plan_items_course_pos
  ON plan_items (course_id, parent_id, position);

CREATE INDEX idx_plan_items_deadline
  ON plan_items (deadline_id)
  WHERE deadline_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 9. Lessons (active, paused on limit exhaustion, or completed sessions)
-- ---------------------------------------------------------------------------
CREATE TABLE lessons (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  plan_item_id TEXT REFERENCES plan_items(id) ON DELETE SET NULL,
  template_id TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused', 'completed')),
  current_stage TEXT,
  provider_id TEXT,
  lesson_rel_path TEXT,
  summary_text TEXT,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(started_at) = 24
      AND started_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  ended_at TEXT
    CHECK (
      ended_at IS NULL
      OR (
        length(ended_at) = 24
        AND ended_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
      )
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    )
) STRICT;

CREATE INDEX idx_lessons_course_status
  ON lessons (course_id, status);

CREATE INDEX idx_lessons_plan_item
  ON lessons (plan_item_id)
  WHERE plan_item_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 10. Evidence (append-only learning evidence powering understanding score)
--     `confidence` and `hint_level` match CONTRACT-04 enums in
--     `mcp-placeholders.internal.ts`.
-- ---------------------------------------------------------------------------
CREATE TABLE evidence (
  id INTEGER PRIMARY KEY,
  course_id TEXT NOT NULL,
  concept_id TEXT NOT NULL,
  lesson_id TEXT REFERENCES lessons(id) ON DELETE SET NULL,
  micro_task_id TEXT,
  verdict TEXT NOT NULL CHECK (verdict IN ('correct', 'partial', 'wrong')),
  confidence TEXT NOT NULL CHECK (confidence IN ('confident', 'unsure', 'guessing')),
  hint_level TEXT NOT NULL DEFAULT 'none'
    CHECK (hint_level IN ('none', 'hint', 'direction', 'solved_step')),
  checked_by TEXT NOT NULL CHECK (checked_by IN ('code', 'model')),
  score_delta REAL NOT NULL,
  board_frame_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  FOREIGN KEY (course_id, concept_id) REFERENCES concepts(course_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_evidence_concept_time
  ON evidence (course_id, concept_id, created_at DESC);

CREATE INDEX idx_evidence_lesson
  ON evidence (lesson_id)
  WHERE lesson_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 11. Memory state (FSRS card state per concept, compatible with ts-fsrs v6)
--     `state`: 0 = New, 1 = Learning, 2 = Review, 3 = Relearning (ts-fsrs).
--     `learning_steps`: present in ts-fsrs v6 (defaults to 0).
--     `elapsed_days`: removed in ts-fsrs v6; kept here as a harmless column
--     (defaults to 0) for backward compatibility.
-- ---------------------------------------------------------------------------
CREATE TABLE memory_state (
  course_id TEXT NOT NULL,
  concept_id TEXT NOT NULL,
  due TEXT NOT NULL
    CHECK (
      length(due) = 24
      AND due GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  stability REAL NOT NULL DEFAULT 0 CHECK (stability >= 0),
  difficulty REAL NOT NULL DEFAULT 0 CHECK (difficulty >= 0),
  elapsed_days REAL NOT NULL DEFAULT 0 CHECK (elapsed_days >= 0),
  scheduled_days REAL NOT NULL DEFAULT 0 CHECK (scheduled_days >= 0),
  learning_steps INTEGER NOT NULL DEFAULT 0 CHECK (learning_steps >= 0),
  reps INTEGER NOT NULL DEFAULT 0 CHECK (reps >= 0),
  lapses INTEGER NOT NULL DEFAULT 0 CHECK (lapses >= 0),
  state INTEGER NOT NULL DEFAULT 0 CHECK (state IN (0, 1, 2, 3)),
  last_review TEXT
    CHECK (
      last_review IS NULL
      OR (
        length(last_review) = 24
        AND last_review GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
      )
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  PRIMARY KEY (course_id, concept_id),
  FOREIGN KEY (course_id, concept_id) REFERENCES concepts(course_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_memory_state_due
  ON memory_state (course_id, due);

CREATE INDEX idx_memory_state_due_all
  ON memory_state (due);

-- ---------------------------------------------------------------------------
-- 12. Misconceptions (recorded on confident + wrong; queued for tutor review)
-- ---------------------------------------------------------------------------
CREATE TABLE misconceptions (
  id INTEGER PRIMARY KEY,
  course_id TEXT NOT NULL,
  concept_id TEXT NOT NULL,
  evidence_id INTEGER REFERENCES evidence(id) ON DELETE SET NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'resolved', 'dismissed')),
  occurrences INTEGER NOT NULL DEFAULT 1 CHECK (occurrences >= 1),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(last_seen_at) = 24
      AND last_seen_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  resolved_at TEXT
    CHECK (
      resolved_at IS NULL
      OR (
        length(resolved_at) = 24
        AND resolved_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
      )
    ),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  FOREIGN KEY (course_id, concept_id) REFERENCES concepts(course_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_misconceptions_course_status
  ON misconceptions (course_id, status, concept_id);

-- ---------------------------------------------------------------------------
-- 13. Review items (bank of interactive review tasks; no background generation)
--     `payload_json` carries local-checking data discriminated by `check_type`
--     (validated in zod against CONTRACT-04 `ReviewItemPlaceholder`):
--     - number:    {"unit?": "...", "expectedAnswer": {"check": "number", "value": <num>}}
--     - direction: {"directions": [...], "expectedAnswer": {"check": "direction", "value": <dir>}}
--     - choice:    {"options": [{"id": "...", "label": "..."}], "expectedAnswer": {"check": "choice", "optionId": "<id>"}}
--     - freehand:  {}
--     `estimated_seconds` bounds (10..600) match CONTRACT-04.
-- ---------------------------------------------------------------------------
CREATE TABLE review_items (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  concept_id TEXT NOT NULL,
  format TEXT NOT NULL
    CHECK (format IN ('draw_from_memory', 'find_error', 'predict', 'quick_calc')),
  check_type TEXT NOT NULL
    CHECK (check_type IN ('number', 'direction', 'choice', 'freehand')),
  prompt TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(payload_json) AND json_type(payload_json) = 'object'),
  estimated_seconds INTEGER NOT NULL DEFAULT 60 CHECK (estimated_seconds BETWEEN 10 AND 600),
  source_lesson_id TEXT REFERENCES lessons(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(created_at) = 24
      AND created_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  FOREIGN KEY (course_id, concept_id) REFERENCES concepts(course_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_review_items_concept
  ON review_items (course_id, concept_id);

CREATE INDEX idx_review_items_check_type
  ON review_items (course_id, check_type);

-- ---------------------------------------------------------------------------
-- 14. Review log (history of completed review attempts)
--     `rating`: 1 = Again, 2 = Hard, 3 = Good, 4 = Easy (ts-fsrs).
-- ---------------------------------------------------------------------------
CREATE TABLE review_log (
  id INTEGER PRIMARY KEY,
  review_item_id TEXT REFERENCES review_items(id) ON DELETE SET NULL,
  course_id TEXT NOT NULL,
  concept_id TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('correct', 'partial', 'wrong')),
  confidence TEXT
    CHECK (confidence IS NULL OR confidence IN ('confident', 'unsure', 'guessing')),
  rating INTEGER NOT NULL CHECK (rating IN (1, 2, 3, 4)),
  checked_by TEXT NOT NULL CHECK (checked_by IN ('code', 'model')),
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  fsrs_state_before_json TEXT
    CHECK (
      fsrs_state_before_json IS NULL
      OR (json_valid(fsrs_state_before_json) AND json_type(fsrs_state_before_json) = 'object')
    ),
  fsrs_state_after_json TEXT
    CHECK (
      fsrs_state_after_json IS NULL
      OR (json_valid(fsrs_state_after_json) AND json_type(fsrs_state_after_json) = 'object')
    ),
  reviewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(reviewed_at) = 24
      AND reviewed_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  FOREIGN KEY (course_id, concept_id) REFERENCES concepts(course_id, id) ON DELETE CASCADE
) STRICT;

CREATE INDEX idx_review_log_concept_time
  ON review_log (course_id, concept_id, reviewed_at DESC);

CREATE INDEX idx_review_log_item
  ON review_log (review_item_id)
  WHERE review_item_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 15. Sync state (incremental Moodle, YouTube, and local indexing tracking)
-- ---------------------------------------------------------------------------
CREATE TABLE sync_state (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL
    CHECK (
      source_kind IN (
        'moodle_file',
        'moodle_link',
        'moodle_assignment',
        'moodle_deadline',
        'youtube',
        'local_index'
      )
    ),
  external_key TEXT NOT NULL,
  etag_or_hash TEXT,
  remote_modified_at TEXT
    CHECK (
      remote_modified_at IS NULL
      OR (
        length(remote_modified_at) = 24
        AND remote_modified_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
      )
    ),
  status TEXT NOT NULL DEFAULT 'ok'
    CHECK (status IN ('ok', 'pending', 'missing', 'error')),
  last_error TEXT,
  last_synced_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(last_synced_at) = 24
      AND last_synced_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  PRIMARY KEY (course_id, source_kind, external_key)
) STRICT;

CREATE INDEX idx_sync_state_status
  ON sync_state (course_id, status);

-- ---------------------------------------------------------------------------
-- 16. Series cache (offline cache for World Bank, FRED, and NBU data series)
-- ---------------------------------------------------------------------------
CREATE TABLE series_cache (
  source TEXT NOT NULL CHECK (source IN ('worldbank', 'fred', 'nbu')),
  series_code TEXT NOT NULL,
  country TEXT NOT NULL CHECK (country GLOB '[A-Z][A-Z]'),
  year_from INTEGER NOT NULL CHECK (year_from BETWEEN 1800 AND 2100),
  year_to INTEGER NOT NULL CHECK (year_to BETWEEN 1800 AND 2100 AND year_to >= year_from),
  unit TEXT,
  attribution TEXT NOT NULL,
  points_json TEXT NOT NULL
    CHECK (json_valid(points_json) AND json_type(points_json) = 'array'),
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(fetched_at) = 24
      AND fetched_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  expires_at TEXT
    CHECK (
      expires_at IS NULL
      OR (
        length(expires_at) = 24
        AND expires_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
      )
    ),
  PRIMARY KEY (source, series_code, country, year_from, year_to)
) STRICT;

CREATE INDEX idx_series_cache_expires
  ON series_cache (expires_at)
  WHERE expires_at IS NOT NULL;
