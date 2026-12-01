import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { t } from '../i18n';
import { CRASH_KEY, crashReport } from '../crash';

interface State {
  message: string | null;
}

/**
 * The last net under the tree.
 *
 * Without one, an error thrown while rendering the chat unmounted everything and
 * left the window black — no line, no hint, and a webview with no console to
 * read. This says what broke on screen and keeps the same words in
 * `localStorage`, so a report can be made from outside the window (`crash.ts`).
 *
 * It is deliberately the only class component in the tree: an error boundary has
 * no hook form, and React's answer to a throw would otherwise be an empty page.
 */
export class Crash extends Component<{ children: ReactNode }, State> {
  state: State = { message: null };

  static getDerivedStateFromError(error: unknown): State {
    return { message: error instanceof Error ? error.message : String(error) };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    try {
      // Deliberately `localStorage` and not the preferences file: this runs in the
      // engine that is about to die, and a debounced write would be lost with it. The
      // report is the one thing here that cannot wait for a flush.
      localStorage.setItem(CRASH_KEY, crashReport(error, info.componentStack));
    } catch {
      // A full or refused localStorage must not turn one crash into two.
    }
  }

  render() {
    const { message } = this.state;
    if (message === null) return this.props.children;
    return (
      <div className="crash" role="alert">
        <h1>{t('common.crash.title')}</h1>
        <p>{t('common.crash.body')}</p>
        <code>{message}</code>
        <button type="button" onClick={() => window.location.reload()}>
          {t('common.crash.reload')}
        </button>
      </div>
    );
  }
}
