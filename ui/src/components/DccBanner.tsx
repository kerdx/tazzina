import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { compose, dccAccept, dccOffers, dccRefuse } from '../api';
import type { DccOffer } from '../api';
import './network.css';

interface Props {
  server: string;
  token: string;
  /** The window the banners belong to: `slug/name`, the id every row carries. */
  network: string;
  channel: string;
  /** What the socket pushed — filed by `App.tsx` through `dcc.ts::foldDcc`. */
  offers: DccOffer[];
}

/** Bytes, as a reader reads them. Not a progress bar: nothing is being sent. */
function sizeLabel(bytes: number | null | undefined): string | null {
  if (typeof bytes !== 'number' || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The consent prompt for an inbound `DCC SEND` (`CLIENT_PROTOCOL.md` §4b).
 *
 * It lives in the window the payload named — the protocol is emphatic that an
 * offer is not window state and that the window is **not** created for it, which
 * is why this is a strip above the thread and not a row that makes a window
 * appear. `channel` is very often `$server`, because a CTCP from a stranger mints
 * no window at all.
 *
 * The cold path is here, and not in the app: an offer is announced once and
 * PubSub does not replay, so a reload loses the banner while the hold keeps
 * running. The request is per **network** and cached for the session — asking per
 * window would be the fan-out the house rules forbid. What the two lists become is
 * `compose::merge_offers`: one banner per handle, asked when a list changes.
 *
 * Two things the copy must not get wrong: «Accetta» means *admitted and started*,
 * never *arrived*, and «Rifiuta» sends nothing to the peer — IRC has `DCC REJECT`
 * and not using it is a choice, so the × says what it does and not what it spares.
 */
export function DccBanner({ server, token, network, channel, offers }: Props) {
  const tr = useT();
  const [cold, setCold] = useState<DccOffer[]>([]);
  /**
   * The live list and the cold one, one banner per handle.
   *
   * The merge is the session's (`compose::merge_offers`), and it is a **request**: it
   * is asked when one of the two lists changes and the answer is kept, never called
   * while drawing — a door per paint would be a round trip per render. The live push
   * wins a tie there because the cold answer may be a moment older than what arrived
   * while it was in flight.
   *
   * It starts as the live list, which is what the socket already brought: with nothing
   * cold that is exactly the answer, and the banner is not a paint behind.
   */
  const [merged, setMerged] = useState<DccOffer[]>(offers);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Networks already asked, so a window switch does not re-ask the same one. */
  const asked = useRef(new Set<string>());
  /** The content the banners were last resolved for — see the second effect. */
  const mergedFor = useRef<string | null>(null);

  useEffect(() => {
    if (network === '' || asked.current.has(network)) return;
    asked.current.add(network);
    void dccOffers(server, token, network)
      .then((answer) => setCold(answer.offers ?? []))
      .catch(() => setCold([]));
  }, [server, token, network]);

  useEffect(() => {
    const args = { live: offers, cold };
    // A prop's identity is not its content: a window with no offers is handed a fresh
    // `[]` on every render of the chat above, and the chat renders on every message. A
    // door keyed on identity would therefore be asked on every paint — the trap this
    // whole move exists to avoid — so it is asked when the two lists *change*.
    const content = JSON.stringify(args);
    if (mergedFor.current === content) return;
    mergedFor.current = content;
    // Nothing on either side: the answer is the empty list, and a window that never saw
    // a DCC does not pay a round trip for it.
    if (offers.length === 0 && cold.length === 0) {
      setMerged((held) => (held.length === 0 ? held : []));
      return;
    }
    let stale = false;
    void compose<DccOffer[]>('dccMerge', args)
      .then((answer) => {
        // A later change of either list has already asked its own question: an answer
        // arriving now would overwrite a newer one.
        if (!stale) setMerged(answer);
      })
      .catch(() => {
        /* an offer that could not be merged leaves the banners where they were */
      });
    return () => {
      stale = true;
    };
  }, [offers, cold]);

  const shown = merged.filter(
    (offer) => offer.network === undefined || offer.channel === undefined || offer.channel === channel,
  );
  if (shown.length === 0) return null;

  const answer = (offer: DccOffer, take: boolean) => {
    setBusy(offer.offer_id);
    setError(null);
    const run = take
      ? dccAccept(server, token, network, offer.offer_id)
      : dccRefuse(server, token, network, offer.offer_id);
    void run
      // Both answers only say the request was taken. The banner comes down when
      // the server broadcasts the resolution — including for a decision taken on
      // another device — so nothing is removed optimistically here.
      .catch((why: unknown) => setError(String(why)))
      .finally(() => setBusy(null));
  };

  return (
    <div className="dcc-banners" role="region" aria-label={tr('shell.dcc.region')}>
      {shown.map((offer) => {
        const size = sizeLabel(offer.size);
        return (
          <div className="dcc-banner" key={offer.offer_id}>
            <p className="dcc-ask">
              {tr('shell.dcc.ask', {
                from: offer.from ?? tr('shell.dcc.someone'),
                file: offer.filename ?? tr('shell.dcc.aFile'),
              })}
              {size !== null && <span className="dcc-size"> · {size}</span>}
            </p>
            <p className="settings-note">{tr('shell.dcc.note')}</p>
            <div className="perform-actions">
              <button
                type="button"
                className="perform-save"
                disabled={busy === offer.offer_id}
                onClick={() => answer(offer, true)}
              >
                {tr('shell.dcc.accept')}
              </button>
              <button
                type="button"
                className="perform-save"
                disabled={busy === offer.offer_id}
                onClick={() => answer(offer, false)}
              >
                {tr('shell.dcc.refuse')}
              </button>
            </div>
          </div>
        );
      })}
      {error !== null && (
        <p className="settings-error">{tr('shell.network.refused', { reason: error })}</p>
      )}
    </div>
  );
}
