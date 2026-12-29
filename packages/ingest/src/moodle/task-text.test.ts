import { describe, expect, it } from 'vitest';
import { taskText } from './task-text.js';

const read = (html: string) => taskText(html, () => Promise.resolve());

describe('taskText', () => {
  it.each([
    ['', ''],
    ['<p> </p><script>x</script><!-- y -->', ''],
    ['a &amp; b &lt;c&gt;\n d', 'a & b <c> d'],
    ['<h3>Task</h3><ol><li>one</li><li>two</li></ol>', 'Task\n\n- one\n\n- two'],
    ['x<sup>2</sup> + y<sub>i</sub>', 'x^{2} + y_{i}'],
    ['see <img src="x" alt="\\frac{1}{2}">.', 'see  \\frac{1}{2} .'],
    ['<table><tr><td>P</td><td>10</td></tr><tr><td>Q</td><td>5</td></tr></table>', 'P 10\n\nQ 5'],
    ['<pre>if a:\n  b = 1</pre> next  one', 'if a:\n  b = 1\n next one'],
    ['<p>Код доступу</p><p>: 4829139</p><p>Далі</p>', '[…]\n\n[…]\n\nДалі'],
    ['<a href="https://a.test/?x=1&amp;token=S">Read</a> it', 'Read (https://a.test/?x=1) it'],
    ['<a href="https://a.test/b">https://a.test/b</a>', 'https://a.test/b'],
    ['<a href="/mod/page">Page</a>, <a name="x">y</a>', 'Page, y'],
    ['Zoom https://u:S@z.test/, and https://a.test/b.', 'Zoom […], and https://a.test/b.'],
  ])('%s', async (html, text) => {
    expect(await read(html)).toBe(text);
  });

  it('keeps long lines and cuts a huge text', async () => {
    const words = 'trade '.repeat(1500).trim();
    const text = await read(`<p>${words} pwd=S</p>`);
    expect(text.split('\n').slice(0, -1).join(' ')).toMatch(/^(trade ?)+$/);
    expect(text.endsWith('\n[…]')).toBe(true);
    const huge = await read('<p>word</p>'.repeat(60_000));
    expect(huge.length).toBeLessThan(110_000);
    expect(huge.endsWith('\n…')).toBe(true);
  });
});
