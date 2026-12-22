// Names for readers of the other alphabet. Ukraine's official table: Cabinet of Ministers
// resolution 55 of 27 January 2010, https://zakon.rada.gov.ua/laws/show/55-2010-%D0%BF

const LETTERS = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y',
  і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's',
  т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ю: 'iu', я: 'ia',
  ь: '',
  // Russian letters, not in the table, in case a name has them
  ё: 'io', ъ: '', ы: 'y', э: 'e',
};
const AT_WORD_START = { є: 'ye', ї: 'yi', й: 'y', ю: 'yu', я: 'ya' };
const APOSTROPHE_INSIDE = /(?<=[а-яґєіїё])['’ʼ](?=[а-яґєіїё])/gi;

function capitalize(latin) {
  return latin.charAt(0).toUpperCase() + latin.slice(1);
}

/** For example "Олена" to "Olena". Anything that is not Cyrillic stays as it is. */
export function toLatin(name) {
  // "зг" would otherwise read as "ж"
  const prepared = name.replace(APOSTROPHE_INSIDE, '').replace(/(з)г/gi, '$1\u0000');
  let result = '';
  let isInWord = false;
  for (const letter of prepared) {
    const lower = letter.toLowerCase();
    let latin = letter === '\u0000' ? 'gh' : LETTERS[lower];
    if (latin === undefined) {
      result += letter;
      isInWord = /\p{L}/u.test(letter);
      continue;
    }
    if (!isInWord) latin = AT_WORD_START[lower] ?? latin;
    result += letter === lower ? latin : capitalize(latin);
    isInWord = true;
  }
  return result;
}

/** @param {'en' | 'uk'} reader language of the person who will read it */
export function nameFor(reader, name) {
  return reader === 'en' ? toLatin(name) : name;
}
