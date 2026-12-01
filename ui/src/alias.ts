/**
 * The command aliases of one identity: `name → expansion`, lower-cased names.
 *
 * The server stores the map and validates only its shape; **expanding** it is the
 * client's job, and it is `tazzina_doors::compose` (`alias_json`) — the grammar is
 * cicchetto's, read off `slashCommands.ts::expandAlias/3`, and a cycle comes back as
 * an error naming the chain instead of a hang.
 *
 * What is left here is the type: the settings screen edits this map as data and the
 * composer hands it to the door with the line the reader typed. Nothing expands in
 * the browser any more.
 */
export type AliasTable = Record<string, string>;
