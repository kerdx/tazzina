import type { ReactNode } from 'react';
import { openUrl } from '../api';

interface Props {
  href: string;
  children: ReactNode;
  className?: string;
  title?: string;
}

/**
 * A link that leaves the chat, in the reader's own browser.
 *
 * The click never follows the `href`: `preventDefault` first, then the shell
 * opens the address. Inside a Tauri window an anchor that navigated would
 * replace the app — and the session with it — with a web page. The `href` stays
 * because it is what makes the row a link: copyable, and reachable by keyboard.
 */
export function ExternalLink({ href, children, className, title }: Props) {
  return (
    <a
      href={href}
      className={className}
      title={title}
      rel="noreferrer noopener"
      onClick={(event) => {
        event.preventDefault();
        // A browser that will not start is not something this row can say: the
        // address stays selectable, which is the way out when the shell cannot
        // open it.
        void openUrl(href).catch(() => {});
      }}
    >
      {children}
    </a>
  );
}
