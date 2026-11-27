/** Case- and accent-insensitive key for dictionary lookups. ñ and ç are kept: they change the word. */
export function foldKey(word: string): string {
  return word
    .trim()
    .toLowerCase()
    .replace(/ñ/g, '\u0001')
    .replace(/ç/g, '\u0002')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/\u0001/g, 'ñ')
    .replace(/\u0002/g, 'ç');
}
