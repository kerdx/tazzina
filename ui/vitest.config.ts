import { defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config';

/**
 * What the tests need on top of the app's own Vite config.
 *
 * One thing: `css: true`. `tokens.test.ts` reads `tokens.css` as text (`?raw`) and
 * holds the eighteen palettes to the floors this project measured — every text ink
 * above 4.5:1 on every ground, the focus ring above 3:1, every block defining the same
 * roles. Vitest stubs CSS imports to an empty string by default (a component test does
 * not need a stylesheet), and a stub would make that test pass while measuring nothing:
 * the file it reads would be `''`.
 *
 * Merged over `vite.config.ts` rather than written from scratch, so the React plugin
 * that transforms `.tsx` for the component tests is the same one the app builds with.
 */
export default mergeConfig(viteConfig, defineConfig({ test: { css: true } }));
