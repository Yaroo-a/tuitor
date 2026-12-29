import { describe, expect, it } from 'vitest';
import { cleanUrl } from './link-url.js';
import { cleanName, hasSecret } from './secrets.js';

const wrap = (text: string, times: number): string =>
  times === 0 ? text : encodeURIComponent(wrap(text, times - 1));

describe('hasSecret', () => {
  it.each([
    'token=S',
    'my "token": "S"',
    'user:S@host',
    'pw=S1',
    'access_code=S',
    'accessCode=S',
    'mySid=a1b2c3d4',
    'PHPSESSID=a1b2c3d4',
    'phpsid=a1b2c3d4',
    'key=S',
    'key=chapter1x9',
    'session=a1b2c3d4',
    'code=4/0AbCdEf',
    'code=x9Kq2Lm8',
    'code=4829139',
    'code=a1b2c3d4-e5f6-7890',
    'tk=x9Kq2.Lm',
    'Код доступу: 4829139',
    'Access code: qwerty',
    'Zoom пароль 4829139',
    'пароль: 4821',
    'Passcode: a1b2',
    'ｔｏｋｅｎ＝S',
    'to\u200bken=S',
    '\\u0074oken\\u003dS',
    'eyJhbGciOi.eyJzdWIi.c2ln',
    wrap('token=S', 4),
    wrap('a=1?', 9),
    'x'.repeat(9000),
  ])('sees one in %s', (text) => {
    expect(hasSecret(text)).toBe(true);
  });

  it.each([
    'Lecture 3: tariffs = taxes on imports',
    'Key: terms of trade',
    'Token economics',
    'author=Smith&keyword=trade&design=2&assessmentId=abc&page=2',
    'Week 1 (12:30)',
    'resid=ABC123%21105&cid=abc12345&classid=a1b2c3d4&sheetsid=x9y8z7&courseSid2=ab12cd34',
    'code=ECON101&x=1',
    'code=ECON-101&code=Econ%20101&code=101&code=MATH&code=econ101a',
    'course_code=x9Kq2Lm8&tk=2',
    'session=spring2025&key=chapter1&session=week-3',
    'Код курсу: ECON101',
    'Passwords and politics',
    wrap('a=1?', 3),
    '100%',
  ])('sees none in %s', (text) => {
    expect(hasSecret(text)).toBe(false);
  });
});

describe('cleanName', () => {
  it('replaces a name that is an address or has a secret, and keeps the others', () => {
    for (const name of [
      '',
      'see a.test/page',
      'https://a.test',
      'www.a.test',
      'Zoom pwd=S',
      'u:S@h',
    ]) {
      expect(cleanName(name, 'other'), name).toBe('other');
    }
    for (const name of ['Лекція 1. Мито/квоти', 'Reader.pdf', 'a.test', 'Supply & demand?']) {
      expect(cleanName(name, 'other')).toBe(name);
    }
  });
});

describe('an address with a secret in one part', () => {
  it.each([
    ['https://a.test/p?x=1#token=S', 'https://a.test/p?x=1'],
    ['https://a.test/p;token=S/q?x=1#y', 'https://a.test/p/q?x=1#y'],
    [`https://a.test/p?x=1&next=${encodeURIComponent('/q?token=S')}`, 'https://a.test/p?x=1'],
    ['https://a.test/p?x=1&u=https%3A%2F%2Fu%3AS%40b.test%2F', 'https://a.test/p?x=1'],
    [`https://a.test/p?x=1&u=${wrap('a=1?', 9)}`, 'https://a.test/p?x=1'],
  ])('%s keeps the other parts', (raw, clean) => {
    expect(cleanUrl(raw)).toBe(clean);
  });
});
