-- AI Tutor SQLite schema — migration 0002: course sources and material files (ADR 0017).
-- Conventions are those of 0001 (STRICT tables, canonical ISO-8601 UTC timestamps, 0/1 booleans).

-- One file of a course, whatever sources it came from. `materials` keeps one row per page of the
-- same (course_id, rel_path); the import writes both tables in one transaction.
-- Upsert with ON CONFLICT DO UPDATE, never INSERT OR REPLACE: REPLACE deletes the row first and
-- the cascade silently removes its material_sources.
CREATE TABLE material_files (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL CHECK (rel_path <> ''),
  sha256 TEXT NOT NULL CHECK (sha256 <> ''),
  kind TEXT NOT NULL
    CHECK (kind IN ('slide', 'transcript', 'assignment', 'note', 'syllabus', 'other')),
  kind_override TEXT
    CHECK (
      kind_override IS NULL
      OR kind_override IN ('slide', 'transcript', 'assignment', 'note', 'syllabus', 'other')
    ),
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    CHECK (
      length(updated_at) = 24
      AND updated_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
    ),
  PRIMARY KEY (course_id, rel_path)
) STRICT;

CREATE INDEX idx_material_files_sha256
  ON material_files (course_id, sha256);

-- Which source file brought a library file. The reference is checked at commit, so one
-- transaction may write the two rows in any order.
CREATE TABLE material_sources (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL CHECK (source_id <> ''),
  external_key TEXT NOT NULL CHECK (external_key <> ''),
  rel_path TEXT NOT NULL,
  PRIMARY KEY (course_id, source_id, external_key),
  FOREIGN KEY (course_id, rel_path) REFERENCES material_files (course_id, rel_path)
    ON DELETE CASCADE ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED
) STRICT;

CREATE INDEX idx_material_sources_path
  ON material_sources (course_id, rel_path);

-- Last sync of one source.
CREATE TABLE source_state (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL CHECK (source_id <> ''),
  status TEXT NOT NULL DEFAULT 'never'
    CHECK (status IN ('never', 'syncing', 'ok', 'error')),
  last_synced_at TEXT
    CHECK (
      last_synced_at IS NULL
      OR (
        length(last_synced_at) = 24
        AND last_synced_at GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]T[0-2][0-9]:[0-5][0-9]:[0-5][0-9].[0-9][0-9][0-9]Z'
      )
    ),
  error_code TEXT
    CHECK (error_code IS NULL OR error_code IN ('needs_login', 'not_found', 'unreachable', 'failed')),
  report_json TEXT
    CHECK (report_json IS NULL OR (json_valid(report_json) AND json_type(report_json) = 'object')),
  PRIMARY KEY (course_id, source_id)
) STRICT;

-- `sync_state` gets `source_id` in its key, or two Moodle sources of a course would share rows.
-- SQLite cannot change a primary key, so the table is rebuilt. Rows written before belong to the
-- source that `courseSources` makes from the old `moodleCourseId` ('moodle'); rows of no course
-- source keep ''.
CREATE TABLE sync_state_v2 (
  course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL DEFAULT '',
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
  PRIMARY KEY (course_id, source_id, source_kind, external_key)
) STRICT;

INSERT INTO sync_state_v2 (
  course_id, source_id, source_kind, external_key, etag_or_hash, remote_modified_at, status,
  last_error, last_synced_at
)
SELECT
  course_id,
  CASE WHEN source_kind GLOB 'moodle_*' THEN 'moodle' ELSE '' END,
  source_kind, external_key, etag_or_hash, remote_modified_at, status, last_error, last_synced_at
FROM sync_state;

DROP TABLE sync_state;
ALTER TABLE sync_state_v2 RENAME TO sync_state;

CREATE INDEX idx_sync_state_status
  ON sync_state (course_id, status);
