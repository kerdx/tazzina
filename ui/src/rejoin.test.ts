import { describe, expect, it } from 'vitest';
import { rejoin } from './rejoin';

/** A door that records what was asked, and answers as told. */
function doors(answer: { part?: Error; join?: Error } = {}) {
  const asked: string[] = [];
  return {
    asked,
    doors: {
      part: async (network: string, channel: string) => {
        asked.push(`part ${network} ${channel}`);
        if (answer.part) throw answer.part;
      },
      join: async (network: string, channel: string, key?: string) => {
        asked.push(`join ${network} ${channel}${key === undefined ? '' : ` ${key}`}`);
        if (answer.join) throw answer.join;
      },
    },
  };
}

describe('rejoin', () => {
  // The whole point of the module: a JOIN while the session still holds the
  // channel is a `202` that does nothing, so the PART has to answer first.
  it('leaves before it asks to come back', async () => {
    const { asked, doors: api } = doors();
    const outcome = await rejoin(api, 'azzurra', '#prova');
    expect(asked).toEqual(['part azzurra #prova', 'join azzurra #prova']);
    expect(outcome).toEqual({ ok: true });
  });

  it('asks nothing back when the part itself was refused', async () => {
    const { asked, doors: api } = doors({ part: new Error('422 no_session') });
    const outcome = await rejoin(api, 'azzurra', '#prova');
    expect(asked).toEqual(['part azzurra #prova']);
    expect(outcome).toEqual({ ok: false, step: 'part', text: '422 no_session' });
  });

  it("names the step that failed, with the server's own words", async () => {
    const { asked, doors: api } = doors({ join: new Error('409 bad_key') });
    const outcome = await rejoin(api, 'azzurra', '#prova');
    // Both were asked — the part succeeded, so it is not asked again.
    expect(asked).toHaveLength(2);
    expect(outcome).toEqual({ ok: false, step: 'join', text: '409 bad_key' });
  });

  it('carries the key to the join only, which is where it is needed', async () => {
    // A PART takes the channel off autojoin together with its key: without it
    // a `+k` channel never comes back.
    const { asked, doors: api } = doors();
    await rejoin(api, 'azzurra', '#prova', 'parola');
    expect(asked).toEqual(['part azzurra #prova', 'join azzurra #prova parola']);
  });
});
