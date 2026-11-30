/**
 * Command aliases: one word the reader invented, expanded before the parser.
 *
 * The server stores the map and validates only its shape (`name → expansion`,
 * lower-cased names, trimmed expansions, a count cap) — **expanding** it is the
 * client's job, and this is where tazzina does it. The grammar is cicchetto's,
 * read off `slashCommands.ts::expandAlias/3`, because an alias that means one
 * thing in the reference client and another here is a trap for the same reader:
 *
 * - the head verb is looked up until it is not an alias, bounded at
 *   {@link MAX_ALIAS_DEPTH} — a cycle is an error naming the chain, not a hang;
 * - a template with **no** placeholder gets the rest appended verbatim;
 * - `$1`…`$9` are the Nth argument (empty when absent), `$N-` the Nth and every
 *   one after, `$*` the raw rest with its own spacing preserved.
 *
 * A single leading `/` in a stored expansion is tolerated: a settings screen
 * submits what was typed, and `/whois` is what a human writes.
 */

/** How many expansions one line may go through before it is called a cycle. */
export const MAX_ALIAS_DEPTH = 5;

export type AliasTable = Record<string, string>;

export interface AliasExpansion {
  verb: string;
  rest: string;
  /** The chain as it was walked, for the error a reader sees. */
  error?: string;
}

const PLACEHOLDER = /\$(\*|[1-9]-?)/;
const PLACEHOLDER_ALL = /\$(\*|[1-9]-?)/g;

/** The whitespace-collapsed arguments of a rest, as cicchetto's `tokens/1`. */
function tokens(rest: string): string[] {
  const trimmed = rest.trim();
  return trimmed === '' ? [] : trimmed.split(/\s+/);
}

/**
 * One template, one rest: the substitution rule.
 *
 * A template with no placeholder appends the rest (so `alias w whois` is
 * `/w pippo` → `/whois pippo`). With one, only substitutions happen — `$*` takes
 * the raw rest, `$1`…`$9` the collapsed arguments, `$N-` the collapsed tail.
 */
export function substituteAlias(template: string, rest: string): string {
  if (!PLACEHOLDER.test(template)) {
    return rest === '' ? template : `${template} ${rest}`;
  }
  const args = tokens(rest);
  return template.replace(PLACEHOLDER_ALL, (_match, group: string) => {
    if (group === '*') return rest;
    const from = Number(group[0]) - 1;
    return group.endsWith('-') ? args.slice(from).join(' ') : (args[from] ?? '');
  });
}

/**
 * Expand a verb and its rest through the alias map.
 *
 * Pure and case-insensitive on the head verb: an alias named `W` is found by
 * `/w`, because the map's keys are lower-cased by the server and the parser's
 * words are lower-cased too.
 */
export function expandAlias(verb: string, rest: string, aliases: AliasTable): AliasExpansion {
  let currentVerb = verb;
  let currentRest = rest;
  const chain: string[] = [verb.toLowerCase()];

  for (let depth = 0; ; depth += 1) {
    const stored = aliases[currentVerb.toLowerCase()];
    if (stored === undefined) return { verb: currentVerb, rest: currentRest };
    if (depth >= MAX_ALIAS_DEPTH) {
      return {
        verb: currentVerb,
        rest: currentRest,
        error: `alias expansion too deep (chain: ${chain.join(' → ')})`,
      };
    }
    const template = stored.replace(/^\//, '');
    const expanded = substituteAlias(template, currentRest).trim();
    const space = expanded.search(/\s/);
    currentVerb = space === -1 ? expanded : expanded.slice(0, space);
    currentRest = space === -1 ? '' : expanded.slice(space + 1).trim();
    chain.push(currentVerb.toLowerCase());
  }
}

/**
 * Expand a whole composer line, if it is a command at all.
 *
 * Text is returned untouched: an alias is about verbs, and a message that starts
 * with a word is a message. The result is what the parser would have seen had the
 * reader typed the expansion.
 */
export function expandLine(line: string, aliases: AliasTable): { line: string; error?: string } {
  const trimmed = line.trim();
  if (!trimmed.startsWith('/')) return { line };
  const match = /^\/(\S*)(?:\s+([\s\S]*))?$/.exec(trimmed);
  const verb = match?.[1] ?? '';
  if (verb === '') return { line };
  const rest = (match?.[2] ?? '').trim();
  const expanded = expandAlias(verb, rest, aliases);
  if (expanded.error) return { line, error: expanded.error };
  const rebuilt = expanded.rest === '' ? `/${expanded.verb}` : `/${expanded.verb} ${expanded.rest}`;
  // Nothing changed: the caller keeps the original string, whitespace and all.
  return { line: rebuilt === `/${verb} ${rest}`.trimEnd() ? line : rebuilt };
}
