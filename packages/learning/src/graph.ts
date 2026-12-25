// Pure immutable concept graph operations (LEARN-01).
// No filesystem, no database, no Node/DOM globals. All traversals are iterative so
// 500-node chains and dense graphs cannot overflow the call stack.
import type { ConceptEdgeRelation, ConceptNode, ConceptsFile } from '@tutor/contracts';
import {
  ConceptGraphError,
  formatCycle,
  type ConceptCycleStep,
  type NormalizedConceptEdge,
} from './types.js';

/** Read-only concept graph built from a validated `ConceptsFile`. */
export interface ConceptGraph {
  readonly schemaVersion: 1;
  readonly courseId: string;
  readonly version: number;
  readonly concepts: readonly Readonly<ConceptNode>[];
  readonly edges: readonly NormalizedConceptEdge[];
  readonly nodeCount: number;
  readonly edgeCount: number;
  /** True when the concept id exists in this graph. */
  hasConcept(id: string): boolean;
  /** Returns the frozen concept node for `id`, or throws `unknown_concept`. */
  getConcept(id: string): Readonly<ConceptNode>;
  /** Direct prerequisite concept ids for `id` (ordered by file order). */
  prerequisites(id: string): readonly string[];
  /** All transitive prerequisite concept ids for `id` (in topological order, excluding `id`). */
  allPrerequisites(id: string): readonly string[];
  /** Direct dependent concept ids for `id` (ordered by file order). */
  dependents(id: string): readonly string[];
  /** All transitive dependent concept ids for `id` (in topological order, excluding `id`). */
  allDependents(id: string): readonly string[];
  /** Direct symmetric `related` concept ids for `id` (ordered by file order). */
  related(id: string): readonly string[];
  /** Stable topological order of all concept ids (ties broken by order in `concepts`). */
  topologicalOrder(): readonly string[];
  /** Depth/level of `id` in the prerequisite DAG (`0` for roots). */
  depth(id: string): number;
  /** Fresh map of `conceptId -> depth` for every concept (suitable for course map layout). */
  depths(): ReadonlyMap<string, number>;
  /** Concept ids with no prerequisites (ordered by file order). */
  roots(): readonly string[];
  /** Exports this graph back into a plain `ConceptsFile` snapshot. */
  toConceptsFile(): ConceptsFile;
}

class MinHeap {
  private readonly items: number[] = [];

  push(value: number): void {
    const items = this.items;
    items.push(value);
    let idx = items.length - 1;
    while (idx > 0) {
      const parentIdx = (idx - 1) >> 1;
      const parent = items[parentIdx];
      const current = items[idx];
      if (parent === undefined || current === undefined || parent <= current) break;
      items[parentIdx] = current;
      items[idx] = parent;
      idx = parentIdx;
    }
  }

  pop(): number | undefined {
    const items = this.items;
    if (items.length === 0) return undefined;
    const min = items[0];
    const last = items.pop();
    if (items.length > 0 && last !== undefined) {
      items[0] = last;
      let idx = 0;
      while (true) {
        const leftIdx = idx * 2 + 1;
        const rightIdx = leftIdx + 1;
        const current = items[idx];
        if (current === undefined) break;
        let smallest = idx;
        let smallestVal = current;
        const left = items[leftIdx];
        if (left !== undefined && left < smallestVal) {
          smallest = leftIdx;
          smallestVal = left;
        }
        const right = items[rightIdx];
        if (right !== undefined && right < smallestVal) {
          smallest = rightIdx;
        }
        if (smallest === idx) break;
        const swapVal = items[smallest];
        if (swapVal === undefined) break;
        items[idx] = swapVal;
        items[smallest] = current;
        idx = smallest;
      }
    }
    return min;
  }
}

function freezeConcept(node: ConceptNode): ConceptNode {
  const sources = node.sources !== undefined ? [...node.sources] : undefined;
  if (sources !== undefined) {
    Object.freeze(sources);
  }
  const copy: ConceptNode = {
    id: node.id,
    title: node.title,
    ...(node.description !== undefined ? { description: node.description } : {}),
    ...(sources !== undefined ? { sources } : {}),
  };
  return Object.freeze(copy);
}

function unorderedPairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

function compareNumbers(a: number, b: number): number {
  return a - b;
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareCanonicalEdges(a: NormalizedConceptEdge, b: NormalizedConceptEdge): number {
  const fromCmp = compareStrings(a.from, b.from);
  if (fromCmp !== 0) return fromCmp;
  const toCmp = compareStrings(a.to, b.to);
  if (toCmp !== 0) return toCmp;
  return compareStrings(a.relation, b.relation);
}

/**
 * Iterative 3-color DFS over `prerequisite` edges only.
 * Neighbors are sorted by `fileIndex`, so the reported cycle is completely deterministic.
 */
function findPrerequisiteCycle(
  nodes: readonly ConceptNode[],
  dependentsByIdx: readonly (readonly number[])[],
): readonly ConceptCycleStep[] | null {
  const UNVISITED = 0;
  const VISITING = 1;
  const DONE = 2;

  const n = nodes.length;
  const color = new Uint8Array(n);
  const stack: number[] = [];
  const stackPos = new Int32Array(n).fill(-1);
  const nextCursor = new Int32Array(n);

  for (let start = 0; start < n; start++) {
    if (color[start] !== UNVISITED) continue;
    color[start] = VISITING;
    stackPos[start] = stack.length;
    stack.push(start);

    while (stack.length > 0) {
      const current = stack[stack.length - 1];
      if (current === undefined) break;
      const neighbors = dependentsByIdx[current];
      const cursor = nextCursor[current];
      if (neighbors === undefined || cursor === undefined) break;

      if (cursor >= neighbors.length) {
        color[current] = DONE;
        stackPos[current] = -1;
        stack.pop();
        continue;
      }

      nextCursor[current] = cursor + 1;
      const next = neighbors[cursor];
      if (next === undefined) continue;

      const nextColor = color[next];
      if (nextColor === VISITING) {
        const cycleStart = stackPos[next] ?? 0;
        const cycleIndices = stack.slice(cycleStart);
        cycleIndices.push(next);
        const steps: ConceptCycleStep[] = [];
        for (const idx of cycleIndices) {
          const concept = nodes[idx];
          if (concept !== undefined) {
            steps.push(Object.freeze({ id: concept.id, title: concept.title }));
          }
        }
        return Object.freeze(steps);
      }

      if (nextColor === UNVISITED) {
        color[next] = VISITING;
        stackPos[next] = stack.length;
        stack.push(next);
      }
    }
  }

  return null;
}

/**
 * Computes the unique stable topological order via Kahn's algorithm with a min-heap keyed by
 * each concept's file order index (so ties are always broken by order in the file).
 */
function computeTopologicalOrder(
  n: number,
  prereqsByIdx: readonly (readonly number[])[],
  dependentsByIdx: readonly (readonly number[])[],
): number[] {
  const inDegree = new Int32Array(n);
  const ready = new MinHeap();
  for (let i = 0; i < n; i++) {
    const degree = prereqsByIdx[i]?.length ?? 0;
    inDegree[i] = degree;
    if (degree === 0) ready.push(i);
  }

  const order: number[] = [];
  while (true) {
    const current = ready.pop();
    if (current === undefined) break;
    order.push(current);
    const neighbors = dependentsByIdx[current];
    if (neighbors === undefined) continue;
    for (const next of neighbors) {
      const prev = inDegree[next] ?? 0;
      const updated = prev - 1;
      inDegree[next] = updated;
      if (updated === 0) ready.push(next);
    }
  }

  return order;
}

function collectReachable(
  startIdx: number,
  adjacency: readonly (readonly number[])[],
  topoPos: Int32Array,
  nodes: readonly ConceptNode[],
): readonly string[] {
  const visited = new Uint8Array(nodes.length);
  const stack: number[] = [];
  const startNeighbors = adjacency[startIdx];
  if (startNeighbors !== undefined) {
    for (const neighbor of startNeighbors) {
      if (visited[neighbor] === 0) {
        visited[neighbor] = 1;
        stack.push(neighbor);
      }
    }
  }

  const found: number[] = [];
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    found.push(current);
    const neighbors = adjacency[current];
    if (neighbors === undefined) continue;
    for (const neighbor of neighbors) {
      if (visited[neighbor] === 0) {
        visited[neighbor] = 1;
        stack.push(neighbor);
      }
    }
  }

  found.sort((a, b) => (topoPos[a] ?? 0) - (topoPos[b] ?? 0));
  const ids: string[] = [];
  for (const idx of found) {
    const concept = nodes[idx];
    if (concept !== undefined) ids.push(concept.id);
  }
  return Object.freeze(ids);
}

/**
 * Builds an immutable `ConceptGraph` from an already validated `ConceptsFile`.
 * Does not re-run contract length/regex checks, while still guarding against:
 * - Any `prerequisite` cycle (including 1-node self-loops), throwing `code: 'cycle'`.
 * - Unknown edge endpoints if a caller bypassed validation, throwing `code: 'unknown_concept'`.
 * - Symmetric `related` edges (collapsed to one canonical edge with `from < to`).
 * - Pairs with both `prerequisite` and `related` (keeps only the `prerequisite`).
 */
export function buildConceptGraph(file: ConceptsFile): ConceptGraph {
  const nodes: ConceptNode[] = file.concepts.map(freezeConcept);
  const frozenNodes: readonly Readonly<ConceptNode>[] = Object.freeze(nodes);
  const indexById = new Map<string, number>();
  for (const [idx, concept] of nodes.entries()) {
    indexById.set(concept.id, idx);
  }

  // Canonicalize edges: prerequisites win over related; symmetric related collapse to from < to.
  const prereqPairs = new Set<string>();
  const prerequisiteEdges: NormalizedConceptEdge[] = [];
  const relatedByPair = new Map<string, NormalizedConceptEdge>();

  for (const rawEdge of file.edges) {
    if (!indexById.has(rawEdge.from)) {
      throw new ConceptGraphError(
        'unknown_concept',
        `Edge references unknown concept id "${rawEdge.from}".`,
        { conceptId: rawEdge.from },
      );
    }
    if (!indexById.has(rawEdge.to)) {
      throw new ConceptGraphError(
        'unknown_concept',
        `Edge references unknown concept id "${rawEdge.to}".`,
        { conceptId: rawEdge.to },
      );
    }
    const relation: ConceptEdgeRelation = rawEdge.relation ?? 'prerequisite';
    const pair = unorderedPairKey(rawEdge.from, rawEdge.to);
    if (relation === 'prerequisite') {
      prereqPairs.add(pair);
      prerequisiteEdges.push(
        Object.freeze({
          from: rawEdge.from,
          to: rawEdge.to,
          relation: 'prerequisite',
        }),
      );
    } else if (!prereqPairs.has(pair) && !relatedByPair.has(pair)) {
      const from = rawEdge.from < rawEdge.to ? rawEdge.from : rawEdge.to;
      const to = rawEdge.from < rawEdge.to ? rawEdge.to : rawEdge.from;
      relatedByPair.set(pair, Object.freeze({ from, to, relation: 'related' }));
    }
  }
  for (const pair of prereqPairs) {
    relatedByPair.delete(pair);
  }

  const canonicalEdges = [...prerequisiteEdges, ...relatedByPair.values()].sort(
    compareCanonicalEdges,
  );
  const frozenEdges: readonly NormalizedConceptEdge[] = Object.freeze(canonicalEdges);

  const n = nodes.length;
  const prereqsByIdx: number[][] = Array.from({ length: n }, () => []);
  const dependentsByIdx: number[][] = Array.from({ length: n }, () => []);
  const relatedByIdx: number[][] = Array.from({ length: n }, () => []);

  for (const edge of canonicalEdges) {
    const fromIdx = indexById.get(edge.from);
    const toIdx = indexById.get(edge.to);
    if (fromIdx === undefined || toIdx === undefined) continue;
    if (edge.relation === 'prerequisite') {
      prereqsByIdx[toIdx]?.push(fromIdx);
      dependentsByIdx[fromIdx]?.push(toIdx);
    } else {
      relatedByIdx[fromIdx]?.push(toIdx);
      relatedByIdx[toIdx]?.push(fromIdx);
    }
  }

  for (let i = 0; i < n; i++) {
    prereqsByIdx[i]?.sort(compareNumbers);
    dependentsByIdx[i]?.sort(compareNumbers);
    relatedByIdx[i]?.sort(compareNumbers);
  }

  const cycle = findPrerequisiteCycle(nodes, dependentsByIdx);
  if (cycle !== null) {
    throw new ConceptGraphError('cycle', `Prerequisite cycle detected: ${formatCycle(cycle)}`, {
      cycle,
    });
  }

  const topoIndices = computeTopologicalOrder(n, prereqsByIdx, dependentsByIdx);
  if (topoIndices.length !== n) {
    // Defensive guard; `findPrerequisiteCycle` should already have caught every cycle.
    throw new ConceptGraphError('cycle', 'Prerequisite cycle detected in concept graph.');
  }

  const topoPos = new Int32Array(n);
  const topoIds: string[] = [];
  for (const [pos, idx] of topoIndices.entries()) {
    topoPos[idx] = pos;
    const concept = nodes[idx];
    if (concept !== undefined) topoIds.push(concept.id);
  }
  const frozenTopoIds: readonly string[] = Object.freeze(topoIds);

  const depthByIdx = new Int32Array(n);
  for (const idx of topoIndices) {
    const prereqs = prereqsByIdx[idx];
    if (prereqs === undefined || prereqs.length === 0) {
      depthByIdx[idx] = 0;
      continue;
    }
    let maxParentDepth = 0;
    for (const p of prereqs) {
      const parentDepth = depthByIdx[p] ?? 0;
      if (parentDepth > maxParentDepth) maxParentDepth = parentDepth;
    }
    depthByIdx[idx] = maxParentDepth + 1;
  }

  const toIdList = (indices: readonly number[]): readonly string[] => {
    const ids: string[] = [];
    for (const idx of indices) {
      const concept = nodes[idx];
      if (concept !== undefined) ids.push(concept.id);
    }
    return Object.freeze(ids);
  };

  const frozenPrereqs: readonly (readonly string[])[] = prereqsByIdx.map(toIdList);
  const frozenDependents: readonly (readonly string[])[] = dependentsByIdx.map(toIdList);
  const frozenRelated: readonly (readonly string[])[] = relatedByIdx.map(toIdList);
  const rootIds: string[] = [];
  for (let i = 0; i < n; i++) {
    if ((prereqsByIdx[i]?.length ?? 0) === 0) {
      const concept = nodes[i];
      if (concept !== undefined) rootIds.push(concept.id);
    }
  }
  const frozenRoots: readonly string[] = Object.freeze(rootIds);

  const requireIndex = (id: string): number => {
    const idx = indexById.get(id);
    if (idx === undefined) {
      throw new ConceptGraphError('unknown_concept', `Unknown concept id "${id}".`, {
        conceptId: id,
      });
    }
    return idx;
  };

  const graph: ConceptGraph = {
    schemaVersion: 1,
    courseId: file.courseId,
    version: file.version,
    concepts: frozenNodes,
    edges: frozenEdges,
    nodeCount: n,
    edgeCount: frozenEdges.length,
    hasConcept(id: string): boolean {
      return indexById.has(id);
    },
    getConcept(id: string): Readonly<ConceptNode> {
      const idx = requireIndex(id);
      const concept = frozenNodes[idx];
      if (concept === undefined) {
        throw new ConceptGraphError('unknown_concept', `Unknown concept id "${id}".`, {
          conceptId: id,
        });
      }
      return concept;
    },
    prerequisites(id: string): readonly string[] {
      const idx = requireIndex(id);
      return frozenPrereqs[idx] ?? Object.freeze([]);
    },
    allPrerequisites(id: string): readonly string[] {
      const idx = requireIndex(id);
      return collectReachable(idx, prereqsByIdx, topoPos, nodes);
    },
    dependents(id: string): readonly string[] {
      const idx = requireIndex(id);
      return frozenDependents[idx] ?? Object.freeze([]);
    },
    allDependents(id: string): readonly string[] {
      const idx = requireIndex(id);
      return collectReachable(idx, dependentsByIdx, topoPos, nodes);
    },
    related(id: string): readonly string[] {
      const idx = requireIndex(id);
      return frozenRelated[idx] ?? Object.freeze([]);
    },
    topologicalOrder(): readonly string[] {
      return Object.freeze([...frozenTopoIds]);
    },
    depth(id: string): number {
      const idx = requireIndex(id);
      return depthByIdx[idx] ?? 0;
    },
    depths(): ReadonlyMap<string, number> {
      const result = new Map<string, number>();
      for (const [idx, concept] of nodes.entries()) {
        result.set(concept.id, depthByIdx[idx] ?? 0);
      }
      return result;
    },
    roots(): readonly string[] {
      return frozenRoots;
    },
    toConceptsFile(): ConceptsFile {
      return {
        schemaVersion: 1,
        courseId: file.courseId,
        version: file.version,
        concepts: frozenNodes.map(freezeConcept),
        edges: frozenEdges.map((e) => ({ from: e.from, to: e.to, relation: e.relation })),
      };
    },
  };

  return Object.freeze(graph);
}
