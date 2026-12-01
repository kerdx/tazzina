import { useT } from '../i18n';
import { Avatar } from './Avatar';
import { factsOf } from '../whois';
import type { WhoisBundle } from '../whois';

interface Props {
  target: string;
  bundle: WhoisBundle;
  /**
   * The peer's cached avatar as a data URL, when the server had one.
   *
   * The bundle's `avatar_url` is a route that wants a bearer, so the picture
   * arrives here already fetched (`App.tsx::loadPeerAvatar`) — the card never
   * learns how to speak to the server, and a card without one draws the
   * monogram the rest of the app uses.
   */
  avatar?: string;
}

/**
 * One `/WHOIS` answer, drawn where the question was asked.
 *
 * The fields are the protocol's own (`user`, `host`, `actually_host`,
 * `realname`, `server`, `idle_seconds`, `away_message`, `channels`), and the
 * reading of them — which host a ban should name, whether there is an answer at
 * all — is `tazzina_doors::numerics::whois_facts`'s, which the frame carries as
 * `facts`. An answer with nothing in it is said out loud instead of printed as an
 * empty card, because a nick nobody holds is a real answer too.
 */
export function WhoisCard({ target, bundle, avatar }: Props) {
  const tr = useT();
  const facts = factsOf(bundle);
  if (!facts.hasFields) {
    return (
      <div className="whois-card is-empty">
        {tr('rail.whois.empty', { nick: target })}
      </div>
    );
  }

  return (
    <div className="whois-card">
      <div className="whois-head">
        <Avatar name={target} size={44} src={avatar ?? null} />
        <p className="whois-name">
          <strong>{target}</strong>{' '}
          <span className="whois-identity">{facts.identity}</span>
        </p>
      </div>
      {facts.realname !== null && <p className="whois-realname">{facts.realname}</p>}
      <ul className="whois-facts">
        {facts.server !== null && (
          <li>
            <span>{tr('rail.whois.on', { server: facts.server })}</span>
          </li>
        )}
        {facts.isOperator && <li>{tr('rail.whois.operator')}</li>}
        {facts.isRegistered && <li>{tr('rail.whois.registered')}</li>}
        {facts.usingSsl && <li>{tr('rail.whois.secure')}</li>}
        {facts.idle !== null && <li>{tr('rail.whois.idle', { seconds: facts.idle })}</li>}
        {facts.away !== null && <li>{tr('rail.whois.away', { message: facts.away })}</li>}
        {facts.channels.length > 0 && (
          <li>
            <span>{tr('rail.whois.channels')}:</span>{' '}
            <span className="whois-channels">{facts.channels.join(' ')}</span>
          </li>
        )}
      </ul>
      <p className="whois-host">{facts.host ?? ''}</p>
    </div>
  );
}
