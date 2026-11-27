import type { ArticleLang } from './articles.ts';
import type { LexGender } from './lexicon.ts';

/**
 * Gender from the ending — the SECOND opinion, never the first.
 *
 * Endings are right most of the time and wrong often enough to matter (la main,
 * le problème, der Junge), so this is used to cross-check the dictionary and, as
 * a last resort when neither the dictionary nor Claude can say, to make a flagged
 * guess. A rule that fires returns its name so the review note can show it.
 */

interface Rule {
  re: RegExp;
  gender: LexGender;
  name: string;
}

const RULES: Record<ArticleLang, Rule[]> = {
  fr: [
    { re: /(tion|sion|xion)$/i, gender: 'f', name: '-tion' },
    { re: /(té|tié)$/i, gender: 'f', name: '-té' },
    { re: /(ette|elle|esse|ise|ure|ance|ence|ade|ée|ie|ine|ille)$/i, gender: 'f', name: 'feminine ending' },
    { re: /(age|ment|isme|eau|oir|ier|eur)$/i, gender: 'm', name: 'masculine ending' },
  ],
  es: [
    { re: /(ción|sión|dad|tad|tud|umbre|itis|ie)$/i, gender: 'f', name: '-ción/-dad' },
    { re: /(ma|pa|ta)$/i, gender: 'm', name: '-ma (Greek loans)' },
    { re: /(aje|or|án|ón|ambre)$/i, gender: 'm', name: 'masculine ending' },
    { re: /a$/i, gender: 'f', name: '-a' },
    { re: /o$/i, gender: 'm', name: '-o' },
  ],
  it: [
    { re: /(zione|sione|gione|tà|tù|trice|ezza|ite)$/i, gender: 'f', name: '-zione/-tà' },
    { re: /(ore|ismo|ale|mento|ino)$/i, gender: 'm', name: 'masculine ending' },
    { re: /a$/i, gender: 'f', name: '-a' },
    { re: /o$/i, gender: 'm', name: '-o' },
  ],
  pt: [
    { re: /(ção|são|dade|tude|agem|gem|ice|ez)$/i, gender: 'f', name: '-ção/-dade' },
    { re: /(mento|or|ismo|ão)$/i, gender: 'm', name: 'masculine ending' },
    { re: /a$/i, gender: 'f', name: '-a' },
    { re: /o$/i, gender: 'm', name: '-o' },
  ],
  de: [
    { re: /(ung|heit|keit|schaft|ion|tät|ik|ur|ei|in|anz|enz)$/i, gender: 'f', name: '-ung/-heit/-keit' },
    { re: /(chen|lein|ment|um|nis)$/i, gender: 'n', name: '-chen/-lein' },
    { re: /(ling|ismus|er|ig|ich)$/i, gender: 'm', name: 'masculine ending' },
  ],
};

export function endingGuess(lang: ArticleLang, word: string): { gender: LexGender; rule: string } | null {
  for (const rule of RULES[lang]) {
    if (rule.re.test(word)) return { gender: rule.gender, rule: rule.name };
  }
  return null;
}
