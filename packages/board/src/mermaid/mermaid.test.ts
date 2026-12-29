// @vitest-environment jsdom
// The checks around Mermaid (BOARD-11). Mermaid itself needs a page with layout: see the self-test.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import mermaid from 'mermaid';
import { MermaidPictures } from './index';
import { inspectMermaid, isFullDateFormat } from './inspect';
import { MAX_MERMAID_CHARS, cleanMermaidSource } from './source';
import { MAX_SVG_WIDTH, sealSvg } from './svg';

const reason = (f: () => unknown): unknown => {
  try {
    f();
  } catch (e) {
    return (e as { details?: { reason?: string } }).details?.reason ?? e;
  }
  return null;
};

describe('cleanMermaidSource', () => {
  it('cuts configuration out and keeps the line numbers', () => {
    const src =
      '---\nconfig:\n  securityLevel: loose\n---\n%%{init: {"htmlLabels": true}}%%\nflowchart TD\n  A-->B';
    expect(cleanMermaidSource(src)).toBe('\n\n\n\n\nflowchart TD\n  A-->B');
  });

  it('leaves ordinary diagrams and comments alone', () => {
    const src = 'flowchart TD\n  %% { примітка\n  A[Дані: ціна (грн)] -->|"до 50 %"| B<br/>';
    expect(cleanMermaidSource(src)).toBe(src);
  });

  it.each([
    ['syntax', '%%{init: {"theme": "dark"}\nflowchart TD'],
    ['syntax', '%%%%{a}%%{init: {"securityLevel": "loose"}}%%\nflowchart TD'],
    ['syntax', '---\nconfig: {}\nflowchart TD'],
    ['syntax', '  \n '],
    ['external', 'flowchart TD\n click A "https://example.com"'],
    ['external', 'flowchart TD\n click A "javascript:alert(1)"'],
    ['external', 'flowchart TD\n A["<img src=x onerror=alert(1)>"]'],
    ['external', 'flowchart TD\n style A fill:url (x)'],
    ['external', 'flowchart TD\n style A fill:u\\72l(x)'],
    ['unsafe', 'flowchart TD\n A["$$x^2$$"]'],
    ['too_large', 'x'.repeat(MAX_MERMAID_CHARS + 1)],
  ])('%s: %j', (expected, src) => {
    expect(reason(() => cleanMermaidSource(src))).toBe(expected);
  });
});

describe('inspectMermaid, with the parser of Mermaid', () => {
  // Registers the diagram types.
  beforeAll(() => mermaid.initialize({ startOnLoad: false, securityLevel: 'strict' }));

  const inspect = async (code: string): Promise<unknown> => {
    try {
      await inspectMermaid(code, mermaid.detectType(code));
      return null;
    } catch (e) {
      return (e as { details?: { reason?: string } }).details?.reason ?? e;
    }
  };

  it.each([
    'flowchart TD\n A@{ img: "/x.png" }',
    'flowchart TD\n A@{ "img": "/x.png", "label": "x" }',
    'flowchart TD\n A@{ label: "}", img: "//e.example/x.png" }',
    'flowchart TD\n A@{ "\\u0069mg": "/x.png" }',
    'flowchart TD\n A@{ ? img\n : "/x.png" }',
    'flowchart TD\n A@{ shape: icon, icon: "fa:user" }',
    'graph TD\n A --> B@{ img: "/x.png" }',
    'flowchart TD\n A\n click A "/d"',
    'gantt\n x :a, 2026-03-02, 3d\n click a href "/d"',
    'sequenceDiagram\n participant A\n link A: Dash @ /d\n A->>A: x',
    'sequenceDiagram\n participant A\n links A: {"Dash": "/d"}\n A->>A: x',
    'sequenceDiagram\n participant A\n properties A: {"icon": "/x.png"}\n A->>A: x',
    'sequenceDiagram\n participant A\n A->>A: x; Details A: root',
  ])('a picture or link is refused before drawing: %j', async (code) => {
    expect(await inspect(code)).toBe('external');
  });

  it.each([
    'flowchart TD\n A@{ shape: diam, label: "img: ні }" } --> B',
    'sequenceDiagram\n A->>B: details: links, properties\n Note over A: link',
  ])('the same words as plain text are fine: %j', async (code) => {
    expect(await inspect(code)).toBeNull();
  });

  describe('Gantt dates do not depend on the day (B1)', () => {
    const DAYS = ['2026-03-04T10:00:00Z', '2027-09-15T22:00:00Z'];
    const onEachDay = async (code: string) => {
      const seen: unknown[] = [];
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        for (const day of DAYS) {
          vi.setSystemTime(new Date(day));
          const refused = await inspect(code);
          const { db } = await mermaid.mermaidAPI.getDiagramFromText(code);
          const tasks = (db as unknown as { getTasks(): { startTime: Date; endTime: Date }[] })
            .getTasks()
            .map((t) => [t.startTime.getTime(), t.endTime.getTime()]);
          seen.push({ refused, tasks });
        }
      } finally {
        vi.useRealTimers();
      }
      return seen as { refused: unknown; tasks: number[][] }[];
    };

    it.each([
      'gantt\n dateFormat MM-DD\n x :a, 03-02, 3d\n y :02-25, 10d',
      'gantt\n dateFormat MM-DD\n excludes weekends\n x :a, 03-02, 9d',
      'gantt\n dateFormat HH:mm\n x :a, 10:00, 3h',
      'gantt\n dateFormat DD\n x :a, 07, 3d',
    ])('refused, because it does: %j', async (code) => {
      const [one, two] = await onEachDay(code);
      expect(one!.tasks).not.toEqual(two!.tasks);
      expect([one!.refused, two!.refused]).toEqual(['relative_date', 'relative_date']);
    });

    it.each([
      'gantt\n x :a, 2026-03-02, 3d\n y :after a, 2d',
      'gantt\n dateFormat DD.MM.YYYY HH:mm\n excludes weekends\n x :a, 02.03.2026 10:00, 9d',
      'gantt\n dateFormat YY-MM-DD\n x :a, 26-03-02, 3d',
      'gantt\n dateFormat X\n x :a, 1772445600, 3d',
    ])('accepted, because it does not: %j', async (code) => {
      const [one, two] = await onEachDay(code);
      expect(one).toEqual({ refused: null, tasks: one!.tasks });
      expect(two).toEqual(one);
    });

    it('text in brackets is not a part of the date', () => {
      expect(isFullDateFormat('MM-DD [YYYY]')).toBe(false);
      expect(isFullDateFormat('YYYY-MM-DD')).toBe(true);
    });
  });
});

describe('sealSvg', () => {
  const svg = (body: string, box = '0 0 100.4 50') =>
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" id="m" width="100%" style="max-width: 9px" viewBox="${box}">${body}</svg>`;

  it('gives a sized picture with its own font', () => {
    const out = sealSvg(svg('<text>Ціна&nbsp;1</text>'), '@font-face{font-family:"F"}');
    expect(out).toMatchObject({ width: 101, height: 50 });
    expect(out.svg).toMatch(/^<svg [^>]*width="101"[^>]*height="50"/);
    expect(out.svg).toContain('<style>@font-face{font-family:"F"}');
    expect(out.svg).not.toContain('max-width');
  });

  it('drops handlers, links and outside references, keeps references inside', () => {
    const out = sealSvg(
      svg(
        '<a xlink:href="https://example.com"><a href="x"><rect onclick="alert(1)" fill="url(https://e.com/x)"/></a></a>' +
          '<path marker-end="url(#arrow)" style="fill:url(//e.com)"/><use href="#a"/><use xlink:href="//e.com/s.svg#a"/>',
      ),
      '',
    ).svg;
    expect(out).not.toMatch(/<a\b|onclick|e\.com|example\.com|alert/);
    expect(out).toContain('<rect/>');
    expect(out).toContain('marker-end="url(#arrow)"');
    expect(out).toContain('<use href="#a"/><use/>');
  });

  it.each([
    ['script', '<script>alert(1)</script>'],
    ['script inside a link', '<a><script>alert(1)</script></a>'],
    [
      'foreignObject',
      '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>',
    ],
    ['HTML', '<div xmlns="http://www.w3.org/1999/xhtml">x</div>'],
    ['image', '<image href="data:image/png;base64,x"/>'],
    ['animation of an attribute', '<rect><set attributeName="href" to="x"/></rect>'],
    ['style that imports', '<style>@import "x"</style>'],
    ['style that loads', '<style>a{fill:url(https://e.com)}</style>'],
    ['broken XML', '<g>'],
  ])('refuses %s', (_name, body) => {
    expect(reason(() => sealSvg(svg(body), ''))).toBe('unsafe');
  });

  it('refuses an empty and an unreadably wide picture', () => {
    expect(reason(() => sealSvg(svg('', '0 0 0 0'), ''))).toBe('syntax');
    expect(reason(() => sealSvg(svg('', `0 0 ${MAX_SVG_WIDTH + 1} 10`), ''))).toBe('too_large');
  });
});

describe('MermaidPictures', () => {
  const picture = { svg: '<svg/>', width: 1, height: 1 };

  it('draws a text once and gives it an id of its own', async () => {
    const render = vi.fn(() => Promise.resolve(picture));
    const pictures = new MermaidPictures(render);
    expect(pictures.get('pie')).toBeUndefined();
    await Promise.all([pictures.prepare('pie'), pictures.prepare('pie')]);
    await pictures.prepare('pie');
    await pictures.prepare('gantt');
    expect(render).toHaveBeenCalledTimes(2);
    expect(pictures.get('pie')!.id).not.toBe(pictures.get('gantt')!.id);
    const again = new MermaidPictures(render);
    await again.prepare('pie');
    expect(again.get('pie')).toEqual(pictures.get('pie'));
  });

  it('a drawing that hangs is an error, a failed one can be tried again', async () => {
    const hanging = new MermaidPictures(() => new Promise(() => {}), 5);
    await expect(hanging.prepare('pie')).rejects.toMatchObject({
      code: 'render_failed',
      details: { reason: 'timeout' },
    });
    const render = vi.fn(() => Promise.resolve(picture)).mockRejectedValueOnce(new Error('no'));
    const pictures = new MermaidPictures(render);
    await expect(pictures.prepare('pie')).rejects.toThrow('no');
    await pictures.prepare('pie');
    expect(pictures.get('pie')).toBeDefined();
  });
});
