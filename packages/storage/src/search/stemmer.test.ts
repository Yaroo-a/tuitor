import { describe, expect, it } from 'vitest';
import { stemsOf } from './stemmer.js';

const sameWord = (a: string, b: string) => stemsOf(a).some((stem) => stemsOf(b).includes(stem));

describe('stemsOf', () => {
  it.each([
    'мультиплікатор мультиплікатора мультиплікатором мультиплікатору мультиплікатори мультиплікаторів мультиплікаторами',
    'ринок ринку ринком ринки ринків ринкам ринками',
    'ціна ціни ціну ціною цінам цінами',
    'вартість вартості вартістю вартостей вартостями',
    'пропозиція пропозиції пропозицію пропозицією пропозицій пропозиціях',
    'інфляція інфляції інфляцією',
    'дохід доходу доходом доходи доходів',
    'податок податку податки податків',
    'програма програми програм програму',
    'система системи систем системою',
    'режим режиму режимом',
    'рівновага рівноваги рівновазі рівновагу',
    'точка точки точці точок',
    'крива кривої кривих кривими',
    'модель моделі моделей моделлю',
    'гроші грошей грошима',
    'продавець продавця продавців',
    'компʼютер компʼютера компʼютером',
    'попит попиту попитом',
    'market markets',
    'policy policies',
    'price prices pricing priced',
    'tax taxes taxed',
    'supply supplies supplied supplying',
    'run running',
    'class classes',
    'elasticity elasticities',
  ])('forms of one word match: %s', (line) => {
    const [first, ...rest] = line.split(' ');
    for (const form of rest) {
      expect(sameWord(first!, form), `${first} ~ ${form}`).toBe(true);
      expect(sameWord(form, first!)).toBe(true);
    }
  });

  it.each([
    'ринок ринковий',
    'ринку ринкового',
    'ринок ринкові',
    'гроші грошові',
    'ціна цінний',
    'ціни цінність',
    'банк банкрут',
    'еластичний еластичність',
    'вал валюта',
    'inflation inflationary',
    'market marketing-mix',
    'ввп врп',
    '2025 2026',
  ])('different words stay apart: %s', (line) => {
    const [a, b] = line.split(' ');
    expect(sameWord(a!, b!)).toBe(false);
  });
});
