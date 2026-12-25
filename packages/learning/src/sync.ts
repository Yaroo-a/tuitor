// Transactional sync of a validated `ConceptGraph` into SQLite (LEARN-01).
// Uses a minimal structural DB interface so `@tutor/learning` requires no `@tutor/storage`
// or `better-sqlite3` dependency. Upserts always use `ON CONFLICT DO UPDATE` so cascading
// deletes never silently wipe student progress.
import type { ConceptGraph } from './graph.js';

/** Primitive bind values accepted identically by `better-sqlite3` and `node:sqlite`. */
export type SqlValue = string | number | null;

/** Structural slice of a prepared statement used by `syncConcepts`. */
export interface ConceptsStatement {
  run(...params: SqlValue[]): { changes: number | bigint };
  get(...params: SqlValue[]): unknown;
  all(...params: SqlValue[]): unknown[];
}

/**
 * Structural slice of a synchronous SQLite database (compatible with `better-sqlite3` `Db`
 * from `@tutor/storage`). Callers must open the database with `PRAGMA foreign_keys = ON`.
 */
export interface ConceptsDb {
  prepare(sql: string): ConceptsStatement;
  transaction<TResult>(fn: () => TResult): () => TResult;
}

/** Outcome of syncing a `ConceptGraph` into SQLite for one course. */
export interface ConceptSyncReport {
  readonly added: readonly string[];
  readonly updated: readonly string[];
  readonly removed: readonly string[];
  readonly orphaned: readonly string[];
  readonly unchanged: readonly string[];
}

interface ExistingConceptRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly sourcesJson: string;
  readonly status: string;
  readonly understanding: number;
  readonly manualOverride: string | null;
}

interface ExistingEdgeRow {
  readonly conceptId: string;
  readonly prerequisiteId: string;
  readonly relation: string;
}

const SELECT_EXISTING_CONCEPTS_SQL = `
  SELECT id, title, description, sources_json, status, understanding, manual_override
  FROM concepts
  WHERE course_id = ?
  ORDER BY id
`;

const SELECT_EXISTING_EDGES_SQL = `
  SELECT concept_id, prerequisite_id, relation
  FROM concept_edges
  WHERE course_id = ?
  ORDER BY concept_id, prerequisite_id
`;

const INSERT_CONCEPT_SQL = `
  INSERT INTO concepts (course_id, id, title, description, sources_json, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (course_id, id) DO UPDATE SET
    title = excluded.title,
    description = excluded.description,
    sources_json = excluded.sources_json,
    updated_at = excluded.updated_at
`;

const UPDATE_CONCEPT_SQL = `
  UPDATE concepts
  SET title = ?, description = ?, sources_json = ?, updated_at = ?
  WHERE course_id = ? AND id = ?
`;

const DELETE_CONCEPT_SQL = `
  DELETE FROM concepts
  WHERE course_id = ? AND id = ?
`;

const UPSERT_EDGE_SQL = `
  INSERT INTO concept_edges (course_id, concept_id, prerequisite_id, relation, created_at)
  VALUES (?, ?, ?, ?, ?)
  ON CONFLICT (course_id, concept_id, prerequisite_id) DO UPDATE SET
    relation = excluded.relation
`;

const DELETE_EDGE_SQL = `
  DELETE FROM concept_edges
  WHERE course_id = ? AND concept_id = ? AND prerequisite_id = ?
`;

const HAS_DEPENDENT_PROGRESS_SQL = `
  SELECT 1 AS found
  WHERE EXISTS (SELECT 1 FROM evidence WHERE course_id = ? AND concept_id = ?)
     OR EXISTS (SELECT 1 FROM memory_state WHERE course_id = ? AND concept_id = ?)
     OR EXISTS (SELECT 1 FROM misconceptions WHERE course_id = ? AND concept_id = ?)
     OR EXISTS (SELECT 1 FROM review_items WHERE course_id = ? AND concept_id = ?)
     OR EXISTS (SELECT 1 FROM review_log WHERE course_id = ? AND concept_id = ?)
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') {
    throw new Error(`Expected string column "${key}" while syncing concepts.`);
  }
  return value;
}

function readNumber(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  if (typeof value !== 'number') {
    throw new Error(`Expected numeric column "${key}" while syncing concepts.`);
  }
  return value;
}

function readNullableString(row: Record<string, unknown>, key: string): string | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`Expected nullable string column "${key}" while syncing concepts.`);
  }
  return value;
}

function parseExistingConcept(raw: unknown): ExistingConceptRow {
  if (!isRecord(raw)) {
    throw new Error('Expected concept row object while syncing concepts.');
  }
  return {
    id: readString(raw, 'id'),
    title: readString(raw, 'title'),
    description: readString(raw, 'description'),
    sourcesJson: readString(raw, 'sources_json'),
    status: readString(raw, 'status'),
    understanding: readNumber(raw, 'understanding'),
    manualOverride: readNullableString(raw, 'manual_override'),
  };
}

function parseExistingEdge(raw: unknown): ExistingEdgeRow {
  if (!isRecord(raw)) {
    throw new Error('Expected concept_edges row object while syncing concepts.');
  }
  return {
    conceptId: readString(raw, 'concept_id'),
    prerequisiteId: readString(raw, 'prerequisite_id'),
    relation: readString(raw, 'relation'),
  };
}

function edgeKey(conceptId: string, prerequisiteId: string): string {
  return `${conceptId}\0${prerequisiteId}`;
}

function sourcesEqual(existingJson: string, expected: readonly string[]): boolean {
  let parsed: unknown;
  try {
    parsed = JSON.parse(existingJson);
  } catch {
    return false;
  }
  if (!Array.isArray(parsed)) {
    return false;
  }
  const items: readonly unknown[] = parsed;
  if (items.length !== expected.length) {
    return false;
  }
  for (let i = 0; i < expected.length; i++) {
    if (items[i] !== expected[i]) return false;
  }
  return true;
}

function hasConceptProgress(row: ExistingConceptRow): boolean {
  return row.status !== 'new' || row.understanding !== 0 || row.manualOverride !== null;
}

function sortIds(ids: string[]): readonly string[] {
  return ids.sort();
}

/**
 * Syncs a validated `ConceptGraph` into `concepts` and `concept_edges` for `graph.courseId`
 * inside ONE transaction:
 * - Inserts new concepts and updates changed metadata without touching mastery state.
 * - Upserts canonical edges (`concept_id = edge.to`, `prerequisite_id = edge.from`) and
 *   removes edges absent from the graph.
 * - Keeps removed concepts that have any dependent rows in `evidence`, `memory_state`,
 *   `misconceptions`, `review_items`, `review_log` (or non-default mastery/override fields)
 *   and reports them as `orphaned`.
 * - Deletes removed concepts only when they have no progress rows.
 * - Never modifies rows belonging to other courses.
 * - Idempotent: running twice with the same graph performs no writes.
 */
export function syncConcepts(
  db: ConceptsDb,
  graph: ConceptGraph,
  now: Date = new Date(),
): ConceptSyncReport {
  const ts = now.toISOString();
  const courseId = graph.courseId;

  const run = db.transaction((): ConceptSyncReport => {
    const existingConcepts = new Map<string, ExistingConceptRow>();
    for (const raw of db.prepare(SELECT_EXISTING_CONCEPTS_SQL).all(courseId)) {
      const row = parseExistingConcept(raw);
      existingConcepts.set(row.id, row);
    }

    const existingEdges = new Map<string, ExistingEdgeRow>();
    for (const raw of db.prepare(SELECT_EXISTING_EDGES_SQL).all(courseId)) {
      const row = parseExistingEdge(raw);
      existingEdges.set(edgeKey(row.conceptId, row.prerequisiteId), row);
    }

    const insertConceptStmt = db.prepare(INSERT_CONCEPT_SQL);
    const updateConceptStmt = db.prepare(UPDATE_CONCEPT_SQL);
    const deleteConceptStmt = db.prepare(DELETE_CONCEPT_SQL);
    const upsertEdgeStmt = db.prepare(UPSERT_EDGE_SQL);
    const deleteEdgeStmt = db.prepare(DELETE_EDGE_SQL);
    const hasProgressStmt = db.prepare(HAS_DEPENDENT_PROGRESS_SQL);

    const added: string[] = [];
    const updated: string[] = [];
    const removed: string[] = [];
    const orphaned: string[] = [];
    const unchanged: string[] = [];

    const desiredConceptIds = new Set<string>();
    for (const concept of graph.concepts) {
      desiredConceptIds.add(concept.id);
      const description = concept.description ?? '';
      const sources = concept.sources ?? [];
      const sourcesJson = JSON.stringify(sources);
      const existing = existingConcepts.get(concept.id);

      if (existing === undefined) {
        insertConceptStmt.run(
          courseId,
          concept.id,
          concept.title,
          description,
          sourcesJson,
          ts,
          ts,
        );
        added.push(concept.id);
      } else if (
        existing.title !== concept.title ||
        existing.description !== description ||
        !sourcesEqual(existing.sourcesJson, sources)
      ) {
        updateConceptStmt.run(concept.title, description, sourcesJson, ts, courseId, concept.id);
        updated.push(concept.id);
      } else {
        unchanged.push(concept.id);
      }
    }

    const desiredEdgeKeys = new Set<string>();
    for (const edge of graph.edges) {
      // `edge.from` is the prerequisite and `edge.to` is the dependent concept.
      const conceptId = edge.to;
      const prerequisiteId = edge.from;
      const key = edgeKey(conceptId, prerequisiteId);
      desiredEdgeKeys.add(key);

      const existing = existingEdges.get(key);
      if (existing === undefined || existing.relation !== edge.relation) {
        upsertEdgeStmt.run(courseId, conceptId, prerequisiteId, edge.relation, ts);
      }
    }

    for (const [key, existing] of existingEdges) {
      if (!desiredEdgeKeys.has(key)) {
        deleteEdgeStmt.run(courseId, existing.conceptId, existing.prerequisiteId);
      }
    }

    for (const [id, existing] of existingConcepts) {
      if (desiredConceptIds.has(id)) continue;
      const dependentRow = hasProgressStmt.get(
        courseId,
        id,
        courseId,
        id,
        courseId,
        id,
        courseId,
        id,
        courseId,
        id,
      );
      if (dependentRow !== undefined || hasConceptProgress(existing)) {
        orphaned.push(id);
      } else {
        deleteConceptStmt.run(courseId, id);
        removed.push(id);
      }
    }

    return {
      added: sortIds(added),
      updated: sortIds(updated),
      removed: sortIds(removed),
      orphaned: sortIds(orphaned),
      unchanged: sortIds(unchanged),
    };
  });

  return run();
}
