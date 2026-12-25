// Pure boundary validator mirroring `ConceptsFile` in `packages/contracts/src/learning.ts`.
// No Node/DOM globals, no external dependencies.
import type {
  ConceptEdge,
  ConceptEdgeRelation,
  ConceptNode,
  ConceptsFile,
  ValidationIssue,
} from './types.js';

const COURSE_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const CONCEPT_ID_RE = /^[a-z0-9][a-z0-9_.:-]{0,127}$/;
const ABSOLUTE_PATH_RE = /^([/\\]|[A-Za-z]:)/;
const URL_SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;

const MAX_CONCEPTS = 500;
const MAX_EDGES = 2000;
const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2000;
const MAX_SOURCES_PER_CONCEPT = 50;
const MAX_MATERIAL_REF_LENGTH = 260;

const ROOT_KEYS = new Set(['schemaVersion', 'courseId', 'version', 'concepts', 'edges']);
const CONCEPT_KEYS = new Set(['id', 'title', 'description', 'sources']);
const EDGE_KEYS = new Set(['from', 'to', 'relation']);

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export interface ValidateConceptsOptions {
  /**
   * When true, `prerequisite` self-loops pass schema validation so `buildConceptGraph` can
   * report them as typed `cycle` errors instead of `invalid_schema`. File validation keeps
   * this false to match `ConceptsFile` in `@tutor/contracts`.
   */
  readonly allowPrerequisiteSelfLoop?: boolean | undefined;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkUnknownKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  issues: ValidationIssue[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      const path = prefix.length > 0 ? `${prefix}.${key}` : key;
      issues.push({ path, message: `unrecognized key "${key}"` });
    }
  }
}

function validateMaterialRef(
  value: unknown,
  path: string,
  issues: ValidationIssue[],
): string | null {
  if (typeof value !== 'string') {
    issues.push({ path, message: 'expected string' });
    return null;
  }
  if (value.length < 1 || value.length > MAX_MATERIAL_REF_LENGTH) {
    issues.push({
      path,
      message: `expected string length between 1 and ${String(MAX_MATERIAL_REF_LENGTH)}`,
    });
    return null;
  }
  if (ABSOLUTE_PATH_RE.test(value) || value.split(/[/\\]/).includes('..')) {
    issues.push({
      path,
      message: 'expected a path relative to the course materials, without ".."',
    });
    return null;
  }
  if (value.includes('\0') || URL_SCHEME_RE.test(value)) {
    issues.push({
      path,
      message: 'material path must not contain NUL bytes or URL schemes',
    });
    return null;
  }
  return value;
}

function validateConceptNode(
  raw: unknown,
  index: number,
  issues: ValidationIssue[],
): ConceptNode | null {
  const basePath = `concepts.${String(index)}`;
  if (!isPlainObject(raw)) {
    issues.push({ path: basePath, message: 'expected object' });
    return null;
  }

  checkUnknownKeys(raw, CONCEPT_KEYS, basePath, issues);
  const issueCountBefore = issues.length;

  const rawId = raw['id'];
  let id: string | null = null;
  if (typeof rawId !== 'string') {
    issues.push({ path: `${basePath}.id`, message: 'expected string' });
  } else if (!CONCEPT_ID_RE.test(rawId)) {
    issues.push({
      path: `${basePath}.id`,
      message: 'expected 1–128 lowercase slug chars',
    });
  } else {
    id = rawId;
  }

  const rawTitle = raw['title'];
  let title: string | null = null;
  if (typeof rawTitle !== 'string') {
    issues.push({ path: `${basePath}.title`, message: 'expected string' });
  } else {
    const trimmed = rawTitle.trim();
    if (trimmed.length < 1 || trimmed.length > MAX_TITLE_LENGTH) {
      issues.push({
        path: `${basePath}.title`,
        message: `expected trimmed string length between 1 and ${String(MAX_TITLE_LENGTH)}`,
      });
    } else {
      title = trimmed;
    }
  }

  let description: string | undefined;
  const rawDescription = raw['description'];
  if (rawDescription !== undefined) {
    if (typeof rawDescription !== 'string') {
      issues.push({ path: `${basePath}.description`, message: 'expected string' });
    } else {
      const trimmed = rawDescription.trim();
      if (trimmed.length < 1 || trimmed.length > MAX_DESCRIPTION_LENGTH) {
        issues.push({
          path: `${basePath}.description`,
          message: `expected trimmed string length between 1 and ${String(MAX_DESCRIPTION_LENGTH)}`,
        });
      } else {
        description = trimmed;
      }
    }
  }

  let sources: readonly string[] | undefined;
  const rawSources = raw['sources'];
  if (rawSources !== undefined) {
    if (!Array.isArray(rawSources)) {
      issues.push({ path: `${basePath}.sources`, message: 'expected array' });
    } else if (rawSources.length > MAX_SOURCES_PER_CONCEPT) {
      issues.push({
        path: `${basePath}.sources`,
        message: `expected at most ${String(MAX_SOURCES_PER_CONCEPT)} sources`,
      });
    } else {
      const validatedSources: string[] = [];
      for (const [sourceIndex, rawSource] of rawSources.entries()) {
        const ref = validateMaterialRef(
          rawSource,
          `${basePath}.sources.${String(sourceIndex)}`,
          issues,
        );
        if (ref !== null) validatedSources.push(ref);
      }
      sources = validatedSources;
    }
  }

  if (issues.length !== issueCountBefore || id === null || title === null) {
    return null;
  }

  return {
    id,
    title,
    ...(description !== undefined ? { description } : {}),
    ...(sources !== undefined ? { sources } : {}),
  };
}

function validateConceptEdge(
  raw: unknown,
  index: number,
  issues: ValidationIssue[],
): (ConceptEdge & { readonly relation: ConceptEdgeRelation }) | null {
  const basePath = `edges.${String(index)}`;
  if (!isPlainObject(raw)) {
    issues.push({ path: basePath, message: 'expected object' });
    return null;
  }

  checkUnknownKeys(raw, EDGE_KEYS, basePath, issues);
  const issueCountBefore = issues.length;

  const rawFrom = raw['from'];
  let from: string | null = null;
  if (typeof rawFrom !== 'string') {
    issues.push({ path: `${basePath}.from`, message: 'expected string' });
  } else if (!CONCEPT_ID_RE.test(rawFrom)) {
    issues.push({
      path: `${basePath}.from`,
      message: 'expected 1–128 lowercase slug chars',
    });
  } else {
    from = rawFrom;
  }

  const rawTo = raw['to'];
  let to: string | null = null;
  if (typeof rawTo !== 'string') {
    issues.push({ path: `${basePath}.to`, message: 'expected string' });
  } else if (!CONCEPT_ID_RE.test(rawTo)) {
    issues.push({
      path: `${basePath}.to`,
      message: 'expected 1–128 lowercase slug chars',
    });
  } else {
    to = rawTo;
  }

  const rawRelation = raw['relation'];
  let relation: ConceptEdgeRelation = 'prerequisite';
  if (rawRelation !== undefined) {
    if (rawRelation === 'prerequisite' || rawRelation === 'related') {
      relation = rawRelation;
    } else {
      issues.push({
        path: `${basePath}.relation`,
        message: 'expected "prerequisite" or "related"',
      });
    }
  }

  if (issues.length !== issueCountBefore || from === null || to === null) {
    return null;
  }

  return { from, to, relation };
}

/**
 * Validates raw parsed JSON against the `ConceptsFile` contract (unique ids, valid endpoints,
 * no self-loops, no duplicate `(from, to)` edges, strict keys, safe material refs).
 * Multi-node cycle detection is performed separately by `buildConceptGraph`.
 */
export function validateConceptsFile(
  raw: unknown,
  options: ValidateConceptsOptions = {},
): ValidationResult<ConceptsFile> {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(raw)) {
    return { ok: false, issues: [{ path: '', message: 'expected object' }] };
  }

  checkUnknownKeys(raw, ROOT_KEYS, '', issues);

  if (raw['schemaVersion'] !== 1) {
    issues.push({ path: 'schemaVersion', message: 'expected literal 1' });
  }

  const rawCourseId = raw['courseId'];
  let courseId: string | null = null;
  if (typeof rawCourseId !== 'string') {
    issues.push({ path: 'courseId', message: 'expected string' });
  } else if (!COURSE_SLUG_RE.test(rawCourseId)) {
    issues.push({
      path: 'courseId',
      message: 'expected 1–64 chars: letters, digits, "_" or "-"',
    });
  } else {
    courseId = rawCourseId;
  }

  const rawVersion = raw['version'];
  let version: number | null = null;
  if (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion) || rawVersion < 1) {
    issues.push({ path: 'version', message: 'expected integer >= 1' });
  } else {
    version = rawVersion;
  }

  const concepts: ConceptNode[] = [];
  const rawConcepts = raw['concepts'];
  if (!Array.isArray(rawConcepts)) {
    issues.push({ path: 'concepts', message: 'expected array' });
  } else if (rawConcepts.length < 1 || rawConcepts.length > MAX_CONCEPTS) {
    issues.push({
      path: 'concepts',
      message: `expected between 1 and ${String(MAX_CONCEPTS)} concepts`,
    });
  } else {
    for (const [i, item] of rawConcepts.entries()) {
      const node = validateConceptNode(item, i, issues);
      if (node !== null) concepts.push(node);
    }
  }

  const edges: (ConceptEdge & { readonly relation: ConceptEdgeRelation })[] = [];
  const rawEdges = raw['edges'];
  if (!Array.isArray(rawEdges)) {
    issues.push({ path: 'edges', message: 'expected array' });
  } else if (rawEdges.length > MAX_EDGES) {
    issues.push({
      path: 'edges',
      message: `expected at most ${String(MAX_EDGES)} edges`,
    });
  } else {
    for (const [i, item] of rawEdges.entries()) {
      const edge = validateConceptEdge(item, i, issues);
      if (edge !== null) edges.push(edge);
    }
  }

  // Only run cross-field graph checks once individual nodes/edges parsed cleanly.
  if (issues.length > 0 || courseId === null || version === null) {
    return { ok: false, issues };
  }

  const conceptIds = new Set<string>();
  for (const [i, concept] of concepts.entries()) {
    if (conceptIds.has(concept.id)) {
      issues.push({
        path: `concepts.${String(i)}.id`,
        message: `duplicate concept id "${concept.id}"`,
      });
    }
    conceptIds.add(concept.id);
  }

  const allowPrereqSelfLoop = options.allowPrerequisiteSelfLoop === true;
  const edgeKeys = new Set<string>();
  for (const [i, edge] of edges.entries()) {
    if (!conceptIds.has(edge.from)) {
      issues.push({
        path: `edges.${String(i)}.from`,
        message: `unknown concept id "${edge.from}"`,
      });
    }
    if (!conceptIds.has(edge.to)) {
      issues.push({
        path: `edges.${String(i)}.to`,
        message: `unknown concept id "${edge.to}"`,
      });
    }
    if (edge.from === edge.to && !(allowPrereqSelfLoop && edge.relation === 'prerequisite')) {
      issues.push({
        path: `edges.${String(i)}.to`,
        message: `self-loop on concept id "${edge.from}"`,
      });
    }
    const key = `${edge.from}\0${edge.to}`;
    if (edgeKeys.has(key)) {
      issues.push({
        path: `edges.${String(i)}`,
        message: `duplicate edge "${edge.from}" -> "${edge.to}"`,
      });
    }
    edgeKeys.add(key);
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    value: {
      schemaVersion: 1,
      courseId,
      version,
      concepts,
      edges,
    },
  };
}
