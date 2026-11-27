import type { Tier } from '../../shared/types.ts';

/**
 * Four rungs, the current one lit. Shows how much help an item still comes
 * with — which is the one kind of progress this app is happy to display,
 * because it is a property of the item rather than a score for the session.
 */
export function Ladder({ tier }: { tier: Tier }) {
  const labels = ['choose it', 'first and last', 'first letter', 'from nothing'];
  return (
    <span className="ladder" title={labels[tier]} aria-label={`Rung ${tier + 1} of 4: ${labels[tier]}`}>
      {[0, 1, 2, 3].map((rung) => (
        <span key={rung} className={`ladder__rung${rung <= tier ? ' is-on' : ''}`} />
      ))}
    </span>
  );
}
