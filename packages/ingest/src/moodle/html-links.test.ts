import { describe, expect, it } from 'vitest';
import { htmlLinks } from './html-links.js';
import { cleanUrl, isInside, pageKey } from './link-url.js';

const read = (html: string) =>
  [...htmlLinks(html)].flatMap((link) => (link ? [[link.href, link.title]] : []));

describe('htmlLinks', () => {
  it.each([
    [
      '<A HREF="https://a.test/?x=1&amp;y=2">  One\n<b>two</b> </A>',
      'https://a.test/?x=1&y=2',
      'One two',
    ],
    ["<a class=x href='https://a.test/'>a</a>", 'https://a.test/', 'a'],
    [
      '<a title="a > b" href=https://a.test/b>&laquo;b&#8217;&#x21;</a>',
      'https://a.test/b',
      '«b’!',
    ],
    ['<a href="https://a.test/1" href="https://a.test/2">a</a>', 'https://a.test/1', 'a'],
    ['<a href="https://a.test/">unclosed', 'https://a.test/', 'unclosed'],
    ['<a href="https://a.test/">see https://b.test/</a>', 'https://a.test/', 'see https://b.test/'],
    ['<a href="https://a.test/">1 < 2</a>', 'https://a.test/', '1 < 2'],
    ['<iframe title="Film" src="//v.test/e"></iframe>', '//v.test/e', 'Film'],
    ['1 < 2, see (https://a.test/w_(x)).', 'https://a.test/w_(x)', ''],
    ['go: https://a.test/?a=1&amp;b=2, now', 'https://a.test/?a=1&b=2', ''],
  ])('reads %s', (html, href, title) => {
    expect(read(html)).toEqual([[href, title]]);
  });

  it.each([
    '<!-- <a href="https://a.test/">x</a> -->',
    '<!-- https://a.test/',
    '<!-- <b> https://a.test/ -->',
    '<script>var a = "<a href=https://a.test/>";</script>',
    '<STYLE>/* https://a.test/ */</STYLE >',
    '<script>https://a.test/',
    '<img src="https://a.test/i.png" alt="https://a.test/">',
    '<a name="https://a.test/">x</a>',
    '<a href="https://a.test/',
    '',
  ])('finds nothing in %s', (html) => {
    expect(read(html)).toEqual([]);
  });

  it('goes on after an anchor without its end, and after a script', () => {
    expect(
      read('<a href="x:1">1<a href="x:2">2</a><script></p></script><a href="x:3">3</a>'),
    ).toEqual([
      ['x:1', '1'],
      ['x:2', '2'],
      ['x:3', '3'],
    ]);
  });

  it('takes a time in step with the length on hostile texts', () => {
    const count = 100_000;
    for (const part of [
      '<',
      '<a ',
      '<a href="',
      "<a x='",
      '<!--',
      '<script>',
      '<a href=x>',
      '&#',
      'https://a.test/)))',
    ]) {
      const began = performance.now();
      read(part.repeat(count));
      expect(performance.now() - began, part).toBeLessThan(5000);
    }
  }, 60_000);
});

describe('addresses', () => {
  it.each([
    [' https://A.test/a\n', 'https://a.test/a'],
    ['//a.test/a', 'https://a.test/a'],
    ['https://a.test/a?q=x%20y+z#part', 'https://a.test/a?q=x%20y+z#part'],
    ['https://a.test/a?id=1&token=S', 'https://a.test/a?id=1'],
    [
      'https://a.test/a?wstoken=S&privatetoken=S&sesskey=S&access_token=S&X-Amz-Signature=S',
      'https://a.test/a',
    ],
    ['https://a.test/a#access_token=S&x=1', 'https://a.test/a'],
    ['https://a.test/a#/page?token=S', 'https://a.test/a'],
    ['https://a.test/a;jsessionid=S?x=1', 'https://a.test/a?x=1'],
    ['https://a.test/?tokens=5&author=b&design=c', 'https://a.test/?tokens=5&author=b&design=c'],
    ['//www.youtube.com/embed/abcdefghijk?rel=0', 'https://www.youtube.com/watch?v=abcdefghijk'],
  ])('%s becomes %s', (raw, clean) => {
    expect(cleanUrl(raw)).toBe(clean);
  });

  it.each([
    'javascript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,x',
    'ftp://a.test/',
    'file:///etc/passwd',
    'mailto:a@b.test',
    '/mod/page/view.php',
    'view.php?id=1',
    '#top',
    'https:relative',
    'https://user:pass@a.test/',
    'https://',
    `https://a.test/${'x'.repeat(3000)}`,
  ])('refuses %s', (raw) => {
    expect(cleanUrl(raw)).toBeUndefined();
  });

  it('knows one page under several addresses', () => {
    const same = (a: string, b: string) => pageKey(a) === pageKey(b);
    const video = 'https://www.youtube.com/watch?v=abcdefghijk';
    for (const other of [
      'https://youtu.be/abcdefghijk?t=3',
      'https://m.youtube.com/watch?list=x&v=abcdefghijk',
      'https://youtube.com/shorts/abcdefghijk',
    ]) {
      expect(same(video, other), other).toBe(true);
    }
    expect(same(video, 'https://www.youtube.com/watch?v=abcdefghijK')).toBe(false);
    expect(same('https://a.test/x/', 'http://www.a.test/x#part')).toBe(true);
    expect(same('https://a.test/x?a=1', 'https://a.test/x?a=2')).toBe(false);
    expect(same('https://a.test/#/x', 'https://a.test/#/y')).toBe(false);
  });

  it('knows what is inside Moodle', () => {
    const inside = (address: string) => isInside(address, 'https://uni.test/learn/');
    expect(inside('http://www.uni.test/Learn/mod/quiz/view.php')).toBe(true);
    expect(inside('https://uni.test/learn')).toBe(true);
    expect(inside('https://uni.test/learning')).toBe(false);
    expect(inside('https://uni.test/news')).toBe(false);
    expect(inside('https://uni.test.evil.test/learn')).toBe(false);
    expect(isInside('https://uni.test/any', 'https://uni.test')).toBe(true);
  });
});
