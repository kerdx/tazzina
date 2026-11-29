/**
 * A source file, as text, for the tests that have to read the thing they guard.
 *
 * Vite answers `import text from './file?raw'` with the file's own bytes; the
 * type declaration is here so `tsc` knows it too, without pulling Node's types
 * into a UI that must not have them.
 */
declare module '*?raw' {
  const contents: string;
  export default contents;
}
