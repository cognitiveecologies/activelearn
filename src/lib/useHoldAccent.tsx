import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';

import { holdAccentFor, holdCycleFor } from './holdAccent.ts';

/** How long a key has to stay down before it commits as its held (accented) form. */
const HOLD_MS = 350;
/** French only: how often a held vowel steps to the next diacritic in its cycle. */
const CYCLE_MS = 220;

type Hold = {
  key: string;
  fired: boolean;
  timer: ReturnType<typeof setTimeout>;
  cycle?: string[];
  cycleIndex?: number;
  cycleInterval?: ReturnType<typeof setInterval>;
};

/**
 * Hold-to-accent for a controlled answer input. Spread `handlers` onto the
 * input and render `hint` (the French cycle preview) near it. With no lang, or
 * a language with no table, every handler is a no-op and typing is untouched.
 */
export function useHoldAccent(
  lang: string | null | undefined,
  value: string,
  setValue: (updater: (prev: string) => string) => void,
  inputRef: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
) {
  const hold = useRef<Hold | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  // Where the caret should land after the next commit. A ref, not rAF: the hold
  // timer fires outside React's event flow, where rAF has no ordering against commit.
  const pendingCaret = useRef<number | null>(null);

  const insert = useCallback(
    (char: string) => {
      const el = inputRef.current;
      const start = el?.selectionStart ?? null;
      const end = el?.selectionEnd ?? null;
      setValue((prev) => {
        const s = start ?? prev.length;
        const e = end ?? prev.length;
        return prev.slice(0, s) + char + prev.slice(e);
      });
      pendingCaret.current = (start ?? 0) + char.length;
    },
    [inputRef, setValue],
  );

  useLayoutEffect(() => {
    if (pendingCaret.current == null) return;
    const pos = pendingCaret.current;
    pendingCaret.current = null;
    inputRef.current?.setSelectionRange(pos, pos);
  }, [value, inputRef]);

  const clear = useCallback(() => {
    if (!hold.current) return;
    clearTimeout(hold.current.timer);
    if (hold.current.cycleInterval) clearInterval(hold.current.cycleInterval);
    hold.current = null;
    setHint(null);
  }, []);

  // Never leave a timer running past the input (new item, unmount, language change).
  useEffect(() => clear, [clear, lang]);

  /** Commits whatever the hold amounts to: the bare key if it was a tap. */
  const release = useCallback(() => {
    if (!hold.current) return;
    const { key, fired, cycle, cycleIndex } = hold.current;
    clear();
    if (!fired) insert(key);
    else if (cycle && cycleIndex != null) insert(cycle[cycleIndex]);
  }, [clear, insert]);

  const onKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing) return;

      const accented = holdAccentFor(lang, e.key);
      if (accented) {
        e.preventDefault();
        if (e.repeat) return;
        const key = e.key;
        hold.current = {
          key,
          fired: false,
          timer: setTimeout(() => {
            if (hold.current?.key !== key) return;
            hold.current.fired = true;
            insert(accented);
          }, HOLD_MS),
        };
        return;
      }

      const cycle = holdCycleFor(lang, e.key);
      if (cycle) {
        e.preventDefault();
        if (e.repeat) return;
        const key = e.key;
        hold.current = {
          key,
          fired: false,
          cycle,
          cycleIndex: 0,
          timer: setTimeout(() => {
            const h = hold.current;
            if (h?.key !== key) return;
            h.fired = true;
            h.cycleIndex = 1 % cycle.length;
            setHint(cycle[h.cycleIndex]);
            h.cycleInterval = setInterval(() => {
              if (!hold.current) return;
              hold.current.cycleIndex = ((hold.current.cycleIndex ?? 0) + 1) % cycle.length;
              setHint(cycle[hold.current.cycleIndex]);
            }, CYCLE_MS);
          }, HOLD_MS),
        };
      }
    },
    [lang, insert],
  );

  const onKeyUp = useCallback(
    (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // Shift may come up before the letter, so compare case-insensitively.
      if (hold.current?.key.toLowerCase() !== e.key.toLowerCase()) return;
      release();
    },
    [release],
  );

  return { handlers: { onKeyDown, onKeyUp, onBlur: release }, hint };
}

/** The French cycle preview, floated above the input it belongs to. */
export function HoldHint({ hint }: { hint: string | null }) {
  if (!hint) return null;
  return (
    <div
      aria-hidden
      style={{
        position: 'absolute',
        top: -40,
        left: '50%',
        transform: 'translateX(-50%)',
        background: 'var(--ink)',
        color: 'var(--bg)',
        borderRadius: 8,
        padding: '4px 12px',
        fontSize: 20,
        fontWeight: 600,
        lineHeight: 1.3,
        pointerEvents: 'none',
      }}
    >
      {hint}
    </div>
  );
}
