import { useT } from '../i18n';
import { whoisHasFields, whoisHost, whoisIdentity } from '../whois';
import type { WhoisBundle } from '../whois';

interface Props {
  target: string;
  bundle: WhoisBundle;
}

/**
 * One `/WHOIS` answer, drawn where the question was asked.
 *
 * The fields are the protocol's own (`user`, `host`, `actually_host`,
 * `realname`, `server`, `idle_seconds`, `away_message`, `channels`); an answer
 * with nothing in it is said out loud instead of printed as an empty card,
 * because a nick nobody holds is a real answer too.
 */
export function WhoisCard({ target, bundle }: Props) {
  const tr = useT();
  if (!whoisHasFields(bundle)) {
    return (
      <div className="whois-card is-empty">
        {tr('rail.whois.empty', { nick: target })}
      </div>
    );
  }
  const host = whoisHost(bundle);
  const realname = typeof bundle.realname === 'string' ? bundle.realname : '';
  const server = typeof bundle.server === 'string' ? bundle.server : '';
  const idle = typeof bundle.idle_seconds === 'number' ? bundle.idle_seconds : null;
  const away = typeof bundle.away_message === 'string' ? bundle.away_message : '';
  const channels = Array.isArray(bundle.channels) ? bundle.channels.map(String) : [];

  return (
    <div className="whois-card">
      <p className="whois-head">
        <strong>{target}</strong> <span className="whois-identity">{whoisIdentity(target, bundle)}</span>
      </p>
      {realname !== '' && <p className="whois-realname">{realname}</p>}
      <ul className="whois-facts">
        {server !== '' && (
          <li>
            <span>{tr('rail.whois.on', { server })}</span>
          </li>
        )}
        {bundle.is_operator === true && <li>{tr('rail.whois.operator')}</li>}
        {bundle.is_registered === true && <li>{tr('rail.whois.registered')}</li>}
        {bundle.using_ssl === true && <li>{tr('rail.whois.secure')}</li>}
        {idle !== null && <li>{tr('rail.whois.idle', { seconds: idle })}</li>}
        {away !== '' && <li>{tr('rail.whois.away', { message: away })}</li>}
        {channels.length > 0 && (
          <li>
            <span>{tr('rail.whois.channels')}:</span> <span className="whois-channels">{channels.join(' ')}</span>
          </li>
        )}
      </ul>
      <p className="whois-host">{host ?? ''}</p>
    </div>
  );
}
