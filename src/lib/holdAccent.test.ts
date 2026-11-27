import { describe, expect, it } from 'vitest';

import { holdAccentFor, holdCycleFor } from './holdAccent.ts';

describe('hold-to-accent', () => {
  it('Spanish and Irish hold to the acute; Spanish adds ñ ¿ ¡', () => {
    expect(holdAccentFor('es', 'a')).toBe('á');
    expect(holdAccentFor('es', 'n')).toBe('ñ');
    expect(holdAccentFor('es', '?')).toBe('¿');
    expect(holdAccentFor('ga', 'O')).toBe('Ó');
    expect(holdAccentFor('ga', 'n')).toBeUndefined();
  });

  it('French cycles through variants, starting on the bare letter', () => {
    expect(holdCycleFor('fr', 'e')).toEqual(['e', 'é', 'è', 'ê', 'ë']);
    expect(holdCycleFor('fr', 'c')?.[1]).toBe('ç');
    expect(holdAccentFor('fr', 'e')).toBeUndefined();
  });

  it('other languages type normally', () => {
    expect(holdAccentFor('ar', 'a')).toBeUndefined();
    expect(holdCycleFor(null, 'e')).toBeUndefined();
  });
});
