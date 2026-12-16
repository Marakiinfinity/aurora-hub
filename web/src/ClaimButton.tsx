import { useMutation, useQueryClient } from '@tanstack/react-query';
import { put } from './Priorities';

/**
 * Claims an issue open in a dev's areas, offered to them, highlighted for them, or free under an epic,
 * as Contribute does (src/http/take.ts): theirs at the next push, and its panel read again either way.
 */
/** `explain`: where there's room (a panel, a page), what Claim does, beside it. */
export function ClaimButton({ n, explain = false }: { n: number; explain?: boolean }) {
  const qc = useQueryClient();
  const claim = useMutation({
    mutationFn: () => put(`/api/contribute/claims/${n}`, {}),
    // Claimed, or refused (someone took it first): its panel says who holds it now.
    onSettled: () => qc.invalidateQueries({ queryKey: ['issue', n] }),
  });
  return (
    <>
      {claim.error ? <span className="tone-danger">{claim.error.message}</span> : null}
      <button
        type="button"
        className="button"
        aria-label={`Claim #${n}`}
        data-writes=""
        disabled={claim.isPending || claim.isSuccess}
        onClick={() => claim.mutate()}
      >
        Claim
      </button>
      {explain ? <span className="muted claim-hint">Assigns it to you on GitHub; others see it's taken.</span> : null}
    </>
  );
}
