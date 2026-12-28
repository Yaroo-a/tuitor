// @vitest-environment jsdom
// The checks around Mermaid (BOARD-11). Mermaid itself needs a page with layout: see the self-test.
import { describe, expect, it, vi } from 'vitest';
import { MermaidPictures } from './index';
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
    ['external', 'flowchart TD\n A@{ img: "/x.png" }'],
    ['external', 'flowchart TD\n A@{ shape: icon, icon: "fa:user" }'],
    ['unsafe', 'flowchart TD\n A["$$x^2$$"]'],
    ['too_large', 'x'.repeat(MAX_MERMAID_CHARS + 1)],
  ])('%s: %j', (expected, src) => {
    expect(reason(() => cleanMermaidSource(src))).toBe(expected);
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
