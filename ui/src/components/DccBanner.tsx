import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { dccAccept, dccOffers, dccRefuse } from '../api';
import type { DccOffer } from '../api';
import { mergeOffers } from '../dcc';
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
 * window would be the fan-out the house rules forbid.
 *
 * Two things the copy must not get wrong: «Accetta» means *admitted and started*,
 * never *arrived*, and «Rifiuta» sends nothing to the peer — IRC has `DCC REJECT`
 * and not using it is a choice, so the × says what it does and not what it spares.
 */
export function DccBanner({ server, token, network, channel, offers }: Props) {
  const tr = useT();
  const [cold, setCold] = useState<DccOffer[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Networks already asked, so a window switch does not re-ask the same one. */
  const asked = useRef(new Set<string>());

  useEffect(() => {
    if (network === '' || asked.current.has(network)) return;
    asked.current.add(network);
    void dccOffers(server, token, network)
      .then((answer) => setCold(answer.offers ?? []))
      .catch(() => setCold([]));
  }, [server, token, network]);

  const shown = mergeOffers(offers, cold).filter(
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
