// A light stemmer for Ukrainian and English. It only undoes inflection (cases, plurals) and keeps
// derivational suffixes, so «ринок» and «ринковий», or «ціна» and «цінний», stay different words.
//
// A word can have several stems: many endings also occur inside a base form («режим», «програм»).
// Two words are forms of each other when their stem sets intersect.

// Longest first. Left out on purpose: verb endings, which cut plural nouns («витрати»), and the
// dative «-ові», because «ринкові», «грошові» are far more often adjectives.
const ENDINGS = [
  'іями',
  'ьому',
  'ього',
  'ями',
  'ами',
  'има',
  'еві',
  'єві',
  'іях',
  'іям',
  'ією',
  'ому',
  'ьої',
  'ьою',
  'ого',
  'ими',
  'іми',
  'ія',
  'ії',
  'ію',
  'ій',
  'ах',
  'ях',
  'ам',
  'ям',
  'ом',
  'ем',
  'єм',
  'ів',
  'їв',
  'ей',
  'єю',
  'ею',
  'ою',
  'ий',
  'їй',
  'ім',
  'им',
  'ої',
  'их',
  'іх',
  'а',
  'я',
  'о',
  'е',
  'є',
  'и',
  'і',
  'ї',
  'у',
  'ю',
  'ь',
];
const MIN_STEM = 3;
/** «суддя», «життя», «сміття» are not forms of «суд», «жито», «Сміт». */
const KEEP_DOUBLED = new Set(['судд', 'житт', 'смітт']);
const REFLEXIVE = /(?<=[втєло]|ти|ть|ла|ли)(ся|сь)$/u;

/** Vowels that drop or change in oblique cases. */
function alternate(stem: string): string {
  return stem
    .replace(/(?<=[бвгґджзклмнпрстфхцчшщ])ок$/u, 'к') // ринок, ринку
    .replace(/(?<=..)ец$/u, 'ц') // продавець, продавця
    .replace(/хід$/u, 'ход'); // дохід, доходу
}

function ukrainianStems(word: string): string[] {
  const base = word.length > 5 ? word.replace(REFLEXIVE, '') : word;
  // вартість, вартістю; the other cases already contain «ост»
  const abstract = /^(.{2,})іст[ью]$/u.exec(base);
  if (abstract) return [`${abstract[1]!}ост`];

  const ending = ENDINGS.find((e) => base.endsWith(e) && base.length - e.length >= MIN_STEM);
  if (ending === undefined) return [alternate(base)];
  const stem = base.slice(0, -ending.length);
  const stems = [alternate(stem)];
  // The letters of a longer ending are just as often the end of the word itself: «режим»,
  // «програм-и», «основ-і».
  if (ending.length > 1) {
    stems.push(alternate(/[аяоеєиіїую]$/u.test(base) ? base.slice(0, -1) : base));
  }
  // рівновазі, точці
  if (ending === 'і' && stem.endsWith('з')) stems.push(`${stem.slice(0, -1)}г`);
  if (ending === 'і' && stem.endsWith('ц')) stems.push(alternate(`${stem.slice(0, -1)}к`));
  // A consonant doubled before «я», «ю» is single without the ending: «завдання, завдань»,
  // «стаття, статей», «моделлю, модель». Not before «і», or «цінні» would be «ціна».
  if (/^(я|ю|ям|ями|ях)$/.test(ending) && stem.at(-1) === stem.at(-2) && !KEEP_DOUBLED.has(stem)) {
    stems.push(stem.slice(0, -1));
  }
  return stems;
}

function englishStem(word: string): string {
  let stem = word.replace(/ʼs$/u, '');
  if (stem.length <= MIN_STEM) return stem;
  if (/(ss|x|ch|sh)es$/.test(stem)) stem = stem.slice(0, -2);
  else if (/ies$/.test(stem)) stem = stem.slice(0, -2);
  else if (/[^siu]s$/.test(stem)) stem = stem.slice(0, -1);
  const verb = /^(.*[aeiouy].*?)(ing|ed)$/.exec(stem);
  if (verb && verb[1]!.length >= MIN_STEM) {
    stem = verb[1]!.replace(/([bdgmnprt])\1$/, '$1'); // running
  }
  if (stem.length > MIN_STEM) stem = stem.replace(/y$/, 'i').replace(/e$/, '');
  return stem;
}

/** Stems of one lower-case token. Numbers, short words and formulas are returned as they are. */
export function stemsOf(token: string): string[] {
  if (token.length <= MIN_STEM || /\p{N}/u.test(token)) return [token];
  if (/^[\p{Script=Cyrillic}ʼ]+$/u.test(token)) return ukrainianStems(token);
  if (/^[a-zʼ]+$/.test(token)) return [englishStem(token)];
  return [token];
}
