import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadScenario, matchTurn, parseScenario, ScenarioError } from '../src/index.ts';

const dir = fileURLToPath(new URL('../scenarios/', import.meta.url));

describe('scenario schema', () => {
  it('validates every shipped example scenario', () => {
    const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) expect(() => loadScenario(`${dir}${f}`), f).not.toThrow();
  });

  it('fills defaults: agy identity, default mode, tutor server, permission asked', () => {
    const s = parseScenario({ turns: [{ steps: [{ do: 'tool', name: 'board_add_text' }] }] });
    expect(s.identity).toBe('agy');
    expect(s.session.startMode).toBe('default');
    expect(s.turns[0]?.steps[0]).toMatchObject({
      server: 'tutor',
      permission: true,
      call: 'mcp',
      input: {},
    });
  });

  it('rejects unknown steps and unknown keys with a readable path', () => {
    expect(() => parseScenario({ turns: [{ steps: [{ do: 'dance' }] }] })).toThrow(ScenarioError);
    expect(() => parseScenario({ turns: [], nope: 1 })).toThrow(/invalid scenario/);
    expect(() => parseScenario({ turns: [{ steps: [{ do: 'wait', ms: -1 }] }] })).toThrow(
      /turns\.0\.steps\.0/,
    );
  });

  it('reports unreadable and non-JSON files', () => {
    expect(() => loadScenario(`${dir}missing.json`)).toThrow(/cannot read/);
    expect(() => loadScenario(fileURLToPath(import.meta.url))).toThrow(/not valid JSON/);
  });

  it('matches prompts against `when`', () => {
    const when = { contains: ['Поясни'], image: false };
    expect(matchTurn(when, { text: 'Поясни попит', images: 0 })).toBeNull();
    expect(matchTurn(when, { text: 'Інше', images: 0 })).toMatch(/does not contain/);
    expect(matchTurn(when, { text: 'Поясни', images: 1 })).toMatch(/has an image/);
    expect(matchTurn({ contains: [], image: true }, { text: '', images: 0 })).toMatch(/no image/);
    expect(matchTurn(undefined, { text: '', images: 3 })).toBeNull();
  });
});
