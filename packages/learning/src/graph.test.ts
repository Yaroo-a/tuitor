// Unit tests for the pure concept graph module (LEARN-01).
import { describe, expect, it } from 'vitest';
import {
  ConceptGraphError,
  buildConceptGraph,
  formatCycle,
  validateConceptsFile,
  type ConceptEdge,
  type ConceptNode,
  type ConceptsFile,
} from './index.js';

function makeFile(
  concepts: readonly ConceptNode[],
  edges: readonly ConceptEdge[] = [],
  courseId = 'course-1',
): ConceptsFile {
  return {
    schemaVersion: 1,
    courseId,
    version: 1,
    concepts,
    edges,
  };
}

function captureError(fn: () => unknown): ConceptGraphError {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConceptGraphError);
    return err as ConceptGraphError;
  }
  expect.unreachable('Expected function to throw ConceptGraphError');
}

function makeChain(length: number): ConceptsFile {
  const concepts: ConceptNode[] = [];
  const edges: ConceptEdge[] = [];
  for (let i = 0; i < length; i++) {
    concepts.push({ id: `c-${String(i)}`, title: `Concept ${String(i)}` });
    if (i > 0) {
      edges.push({
        from: `c-${String(i - 1)}`,
        to: `c-${String(i)}`,
        relation: 'prerequisite',
      });
    }
  }
  return makeFile(concepts, edges);
}

/** Deterministic PRNG (mulberry32) so generated DAG tests are reproducible. */
function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  const next = makeRng(seed);
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const a = result[i];
    const b = result[j];
    if (a !== undefined && b !== undefined) {
      result[i] = b;
      result[j] = a;
    }
  }
  return result;
}

describe('buildConceptGraph — queries and immutability', () => {
  it('computes roots, direct/transitive prerequisites and dependents, related, and depths', () => {
    const graph = buildConceptGraph(
      makeFile(
        [
          { id: 'c-a', title: 'Alpha', description: ' First ', sources: ['slides/l1.pdf'] },
          { id: 'c-b', title: 'Beta' },
          { id: 'c-c', title: 'Gamma' },
          { id: 'c-d', title: 'Delta' },
          { id: 'c-e', title: 'Epsilon' },
        ],
        [
          { from: 'c-a', to: 'c-b' }, // defaults to prerequisite
          { from: 'c-a', to: 'c-c', relation: 'prerequisite' },
          { from: 'c-b', to: 'c-d', relation: 'prerequisite' },
          { from: 'c-c', to: 'c-d', relation: 'prerequisite' },
          { from: 'c-e', to: 'c-b', relation: 'related' },
        ],
      ),
    );

    expect(graph.nodeCount).toBe(5);
    expect(graph.edgeCount).toBe(5);
    expect(graph.hasConcept('c-a')).toBe(true);
    expect(graph.hasConcept('missing')).toBe(false);
    expect(graph.getConcept('c-a')).toEqual({
      id: 'c-a',
      title: 'Alpha',
      description: 'First',
      sources: ['slides/l1.pdf'],
    });
    expect(graph.roots()).toEqual(['c-a', 'c-e']);
    expect(graph.prerequisites('c-d')).toEqual(['c-b', 'c-c']);
    expect(graph.allPrerequisites('c-d')).toEqual(['c-a', 'c-b', 'c-c']);
    expect(graph.dependents('c-a')).toEqual(['c-b', 'c-c']);
    expect(graph.allDependents('c-a')).toEqual(['c-b', 'c-c', 'c-d']);
    expect(graph.related('c-b')).toEqual(['c-e']);
    expect(graph.related('c-e')).toEqual(['c-b']);
    expect(graph.depth('c-a')).toBe(0);
    expect(graph.depth('c-e')).toBe(0);
    expect(graph.depth('c-b')).toBe(1);
    expect(graph.depth('c-c')).toBe(1);
    expect(graph.depth('c-d')).toBe(2);
    expect(graph.topologicalOrder()).toEqual(['c-a', 'c-b', 'c-c', 'c-d', 'c-e']);

    const depthMap = graph.depths();
    expect(Object.fromEntries(depthMap.entries())).toEqual({
      'c-a': 0,
      'c-b': 1,
      'c-c': 1,
      'c-d': 2,
      'c-e': 0,
    });
  });

  it('returns an immutable snapshot unaffected by input or caller mutations', () => {
    const sources = ['slides/a.pdf'];
    const concepts: ConceptNode[] = [{ id: 'c-a', title: 'Alpha', sources }];
    const edges: ConceptEdge[] = [];
    const graph = buildConceptGraph({
      schemaVersion: 1,
      courseId: 'course-1',
      version: 1,
      concepts,
      edges,
    });

    sources.push('slides/mutated.pdf');
    concepts.push({ id: 'c-b', title: 'Beta' });

    expect(graph.nodeCount).toBe(1);
    expect(graph.getConcept('c-a').sources).toEqual(['slides/a.pdf']);
    expect(Object.isFrozen(graph)).toBe(true);
    expect(Object.isFrozen(graph.concepts)).toBe(true);
    expect(Object.isFrozen(graph.edges)).toBe(true);
    expect(Object.isFrozen(graph.getConcept('c-a'))).toBe(true);
    expect(Object.isFrozen(graph.roots())).toBe(true);

    const depthMap = graph.depths() as Map<string, number>;
    depthMap.set('c-a', 999);
    expect(graph.depth('c-a')).toBe(0);
  });

  it('throws unknown_concept for every lookup with an unknown id', () => {
    const graph = buildConceptGraph(makeFile([{ id: 'c-a', title: 'Alpha' }]));
    const lookups: (() => unknown)[] = [
      () => graph.getConcept('nope'),
      () => graph.prerequisites('nope'),
      () => graph.allPrerequisites('nope'),
      () => graph.dependents('nope'),
      () => graph.allDependents('nope'),
      () => graph.related('nope'),
      () => graph.depth('nope'),
    ];
    for (const lookup of lookups) {
      const error = captureError(lookup);
      expect(error.code).toBe('unknown_concept');
      expect(error.conceptId).toBe('nope');
      expect(error.message).toContain('nope');
    }
  });
});

describe('buildConceptGraph — cycle detection', () => {
  it('rejects a prerequisite self-loop with a cycle error', () => {
    const error = captureError(() =>
      buildConceptGraph(
        makeFile(
          [{ id: 'c-a', title: 'Alpha' }],
          [{ from: 'c-a', to: 'c-a', relation: 'prerequisite' }],
        ),
      ),
    );
    expect(error.code).toBe('cycle');
    expect(error.cycle).toEqual([
      { id: 'c-a', title: 'Alpha' },
      { id: 'c-a', title: 'Alpha' },
    ]);
    expect(error.message).toBe('Prerequisite cycle detected: Alpha (c-a) -> Alpha (c-a)');
  });

  it('rejects a 2-cycle with ids, titles, and closing node', () => {
    const error = captureError(() =>
      buildConceptGraph(
        makeFile(
          [
            { id: 'c-a', title: 'Alpha' },
            { id: 'c-b', title: 'Beta' },
          ],
          [
            { from: 'c-a', to: 'c-b', relation: 'prerequisite' },
            { from: 'c-b', to: 'c-a', relation: 'prerequisite' },
          ],
        ),
      ),
    );
    expect(error.code).toBe('cycle');
    expect(error.cycle).toEqual([
      { id: 'c-a', title: 'Alpha' },
      { id: 'c-b', title: 'Beta' },
      { id: 'c-a', title: 'Alpha' },
    ]);
    expect(error.message).toContain('Alpha (c-a) -> Beta (c-b) -> Alpha (c-a)');
  });

  it('rejects a 3-cycle and excludes any leading tail node', () => {
    const error = captureError(() =>
      buildConceptGraph(
        makeFile(
          [
            { id: 'c-tail', title: 'Tail' },
            { id: 'c-1', title: 'One' },
            { id: 'c-2', title: 'Two' },
            { id: 'c-3', title: 'Three' },
          ],
          [
            { from: 'c-tail', to: 'c-1', relation: 'prerequisite' },
            { from: 'c-1', to: 'c-2', relation: 'prerequisite' },
            { from: 'c-2', to: 'c-3', relation: 'prerequisite' },
            { from: 'c-3', to: 'c-1', relation: 'prerequisite' },
          ],
        ),
      ),
    );
    expect(error.code).toBe('cycle');
    expect(error.cycle).toEqual([
      { id: 'c-1', title: 'One' },
      { id: 'c-2', title: 'Two' },
      { id: 'c-3', title: 'Three' },
      { id: 'c-1', title: 'One' },
    ]);
    expect(error.message).not.toContain('c-tail');
    expect(formatCycle(error.cycle ?? [])).toBe(
      'One (c-1) -> Two (c-2) -> Three (c-3) -> One (c-1)',
    );
  });

  it('rejects a 500-node cycle iteratively without overflowing the stack', () => {
    const chain = makeChain(500);
    const cyclic = makeFile(chain.concepts, [
      ...chain.edges,
      { from: 'c-499', to: 'c-0', relation: 'prerequisite' },
    ]);
    const error = captureError(() => buildConceptGraph(cyclic));
    expect(error.code).toBe('cycle');
    expect(error.cycle).toHaveLength(501);
    expect(error.cycle?.[0]?.id).toBe('c-0');
    expect(error.cycle?.[500]?.id).toBe('c-0');
    expect(error.message).toContain('Concept 0 (c-0)');
    expect(error.message).toContain('Concept 499 (c-499)');
  });

  it('reports one deterministic concrete cycle when two separate cycles exist', () => {
    const concepts: ConceptNode[] = [
      { id: 'a-1', title: 'A1' },
      { id: 'a-2', title: 'A2' },
      { id: 'b-1', title: 'B1' },
      { id: 'b-2', title: 'B2' },
    ];
    const edges: ConceptEdge[] = [
      { from: 'b-1', to: 'b-2', relation: 'prerequisite' },
      { from: 'b-2', to: 'b-1', relation: 'prerequisite' },
      { from: 'a-1', to: 'a-2', relation: 'prerequisite' },
      { from: 'a-2', to: 'a-1', relation: 'prerequisite' },
    ];

    const first = captureError(() => buildConceptGraph(makeFile(concepts, edges)));
    const second = captureError(() => buildConceptGraph(makeFile(concepts, [...edges].reverse())));

    expect(first.code).toBe('cycle');
    expect(first.cycle).toEqual([
      { id: 'a-1', title: 'A1' },
      { id: 'a-2', title: 'A2' },
      { id: 'a-1', title: 'A1' },
    ]);
    expect(second.cycle).toEqual(first.cycle);
    expect(second.message).toBe(first.message);
  });

  it('allows cycles formed through related edges', () => {
    const graph = buildConceptGraph(
      makeFile(
        [
          { id: 'c-a', title: 'Alpha' },
          { id: 'c-b', title: 'Beta' },
          { id: 'c-c', title: 'Gamma' },
        ],
        [
          { from: 'c-a', to: 'c-b', relation: 'related' },
          { from: 'c-b', to: 'c-c', relation: 'related' },
          { from: 'c-c', to: 'c-a', relation: 'related' },
        ],
      ),
    );
    expect(graph.roots()).toEqual(['c-a', 'c-b', 'c-c']);
    expect(graph.topologicalOrder()).toEqual(['c-a', 'c-b', 'c-c']);
    expect(graph.depth('c-a')).toBe(0);
    expect(graph.depth('c-b')).toBe(0);
    expect(graph.depth('c-c')).toBe(0);
  });
});

describe('buildConceptGraph — symmetric related edges', () => {
  it('collapses opposite related edges into one canonical edge (from < to)', () => {
    const concepts: ConceptNode[] = [
      { id: 'c-b', title: 'Beta' },
      { id: 'c-a', title: 'Alpha' },
    ];
    const g1 = buildConceptGraph(
      makeFile(concepts, [
        { from: 'c-b', to: 'c-a', relation: 'related' },
        { from: 'c-a', to: 'c-b', relation: 'related' },
      ]),
    );
    const g2 = buildConceptGraph(
      makeFile(concepts, [{ from: 'c-b', to: 'c-a', relation: 'related' }]),
    );

    expect(g1.edges).toEqual([{ from: 'c-a', to: 'c-b', relation: 'related' }]);
    expect(g2.edges).toEqual(g1.edges);
    expect(g1.related('c-a')).toEqual(['c-b']);
    expect(g1.related('c-b')).toEqual(['c-a']);
    expect(g1.prerequisites('c-a')).toEqual([]);
    expect(g1.prerequisites('c-b')).toEqual([]);
  });

  it('keeps prerequisite when a pair has both prerequisite and related in either order', () => {
    const concepts: ConceptNode[] = [
      { id: 'c-a', title: 'Alpha' },
      { id: 'c-b', title: 'Beta' },
    ];

    const prereqFirst = buildConceptGraph(
      makeFile(concepts, [
        { from: 'c-a', to: 'c-b', relation: 'prerequisite' },
        { from: 'c-b', to: 'c-a', relation: 'related' },
      ]),
    );
    const relatedFirst = buildConceptGraph(
      makeFile(concepts, [
        { from: 'c-b', to: 'c-a', relation: 'related' },
        { from: 'c-a', to: 'c-b', relation: 'prerequisite' },
      ]),
    );

    expect(prereqFirst.edges).toEqual([{ from: 'c-a', to: 'c-b', relation: 'prerequisite' }]);
    expect(relatedFirst.edges).toEqual(prereqFirst.edges);
    expect(prereqFirst.related('c-a')).toEqual([]);
    expect(relatedFirst.related('c-b')).toEqual([]);
    expect(prereqFirst.prerequisites('c-b')).toEqual(['c-a']);
    expect(relatedFirst.prerequisites('c-b')).toEqual(['c-a']);
  });
});

describe('buildConceptGraph — scale, topological order, and stability', () => {
  it('breaks topological ties strictly by file order (not FIFO insertion order)', () => {
    // File order: [c-a (0), c-b (1), c-c (2)], edge: c-b -> c-a.
    // Once c-b is emitted, c-a (index 0) must come before c-c (index 2).
    const graph = buildConceptGraph(
      makeFile(
        [
          { id: 'c-a', title: 'Alpha' },
          { id: 'c-b', title: 'Beta' },
          { id: 'c-c', title: 'Gamma' },
        ],
        [{ from: 'c-b', to: 'c-a', relation: 'prerequisite' }],
      ),
    );
    expect(graph.topologicalOrder()).toEqual(['c-b', 'c-a', 'c-c']);
  });

  it('handles a 500-node DAG with 1996 edges and yields a stable valid topological order', () => {
    const concepts: ConceptNode[] = [];
    for (let i = 0; i < 500; i++) {
      concepts.push({ id: `n-${String(i).padStart(3, '0')}`, title: `Node ${String(i)}` });
    }
    const edges: ConceptEdge[] = [];
    const rng = makeRng(42);
    for (let to = 1; to < 500; to++) {
      const picked = new Set<number>();
      const targetCount = Math.min(4, to);
      // Add deterministic edge from predecessor so the graph stays rich and deep.
      picked.add(to - 1);
      while (picked.size < targetCount) {
        picked.add(Math.floor(rng() * to));
      }
      for (const from of picked) {
        edges.push({
          from: `n-${String(from).padStart(3, '0')}`,
          to: `n-${String(to).padStart(3, '0')}`,
          relation: 'prerequisite',
        });
      }
    }

    const g1 = buildConceptGraph(makeFile(concepts, edges));
    const g2 = buildConceptGraph(makeFile(concepts, shuffle(edges, 99)));
    const order = g1.topologicalOrder();

    expect(order).toHaveLength(500);
    expect(new Set(order).size).toBe(500);
    expect(g2.topologicalOrder()).toEqual(order);

    const pos = new Map<string, number>();
    for (const [idx, id] of order.entries()) {
      pos.set(id, idx);
    }
    for (const edge of g1.edges) {
      if (edge.relation !== 'prerequisite') continue;
      const fromPos = pos.get(edge.from);
      const toPos = pos.get(edge.to);
      expect(fromPos).toBeDefined();
      expect(toPos).toBeDefined();
      expect((fromPos ?? 0) < (toPos ?? 0)).toBe(true);
    }
    expect(g1.roots()).toEqual(['n-000']);
    const depths = g1.depths();
    expect(depths.get('n-000')).toBe(0);
    expect(depths.get('n-499')).toBe(499);
  });

  it('handles a 500-node linear chain without overflowing the stack', () => {
    const graph = buildConceptGraph(makeChain(500));
    expect(graph.nodeCount).toBe(500);
    expect(graph.depth('c-0')).toBe(0);
    expect(graph.depth('c-499')).toBe(499);
    expect(graph.allPrerequisites('c-499')).toHaveLength(499);
    expect(graph.allDependents('c-0')).toHaveLength(499);
    expect(graph.topologicalOrder()[0]).toBe('c-0');
    expect(graph.topologicalOrder()[499]).toBe('c-499');
  });
});

describe('validateConceptsFile', () => {
  it('reports duplicate ids, unknown endpoints, self-loops, duplicates, and unsafe paths', () => {
    const dupId = validateConceptsFile(
      makeFile([
        { id: 'c-a', title: 'A' },
        { id: 'c-a', title: 'B' },
      ]),
    );
    expect(dupId.ok).toBe(false);
    if (!dupId.ok) {
      expect(dupId.issues.some((i) => i.path === 'concepts.1.id')).toBe(true);
    }

    const selfLoop = validateConceptsFile(
      makeFile([{ id: 'c-a', title: 'A' }], [{ from: 'c-a', to: 'c-a', relation: 'prerequisite' }]),
    );
    expect(selfLoop.ok).toBe(false);
    if (!selfLoop.ok) {
      expect(selfLoop.issues.some((i) => i.path === 'edges.0.to')).toBe(true);
    }

    const unknownEdge = validateConceptsFile(
      makeFile([{ id: 'c-a', title: 'A' }], [{ from: 'c-a', to: 'c-missing' }]),
    );
    expect(unknownEdge.ok).toBe(false);
    if (!unknownEdge.ok) {
      expect(unknownEdge.issues.some((i) => i.path === 'edges.0.to')).toBe(true);
    }

    const dupEdge = validateConceptsFile(
      makeFile(
        [
          { id: 'c-a', title: 'A' },
          { id: 'c-b', title: 'B' },
        ],
        [
          { from: 'c-a', to: 'c-b', relation: 'prerequisite' },
          { from: 'c-a', to: 'c-b', relation: 'related' },
        ],
      ),
    );
    expect(dupEdge.ok).toBe(false);
    if (!dupEdge.ok) {
      expect(dupEdge.issues.some((i) => i.path === 'edges.1')).toBe(true);
    }

    const badSource = validateConceptsFile(
      makeFile([{ id: 'c-a', title: 'A', sources: ['../secret.pdf', 'file:///etc/passwd'] }]),
    );
    expect(badSource.ok).toBe(false);
    if (!badSource.ok) {
      expect(badSource.issues.map((i) => i.path)).toEqual([
        'concepts.0.sources.0',
        'concepts.0.sources.1',
      ]);
    }

    const extraKey = validateConceptsFile({ ...makeFile([{ id: 'c-a', title: 'A' }]), extra: 1 });
    expect(extraKey.ok).toBe(false);
    if (!extraKey.ok) {
      expect(extraKey.issues.some((i) => i.path === 'extra')).toBe(true);
    }
  });
});
