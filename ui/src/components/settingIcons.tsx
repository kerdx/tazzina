import type { ReactElement } from 'react';
import {
  BellIcon,
  BellOffIcon,
  DensityIcon,
  EyeIcon,
  GlobeIcon,
  KeyIcon,
  LayoutIcon,
  ListIcon,
  PaletteIcon,
  ServerIcon,
  SignalIcon,
  SortIcon,
  TextSizeIcon,
  ThreadIcon,
} from './Icons';
import type { PreferenceIcon } from '../preferences';

type Glyph = (props: { size?: number; className?: string }) => ReactElement;

/**
 * The ids in `preferences.ts` → the glyphs in `Icons.tsx`.
 *
 * One hop, so the model stays data (no JSX in a file a test imports) and the
 * screen draws a row with `SETTING_ICONS[preference.icon]` in one line.
 */
export const SETTING_ICONS: Record<PreferenceIcon, Glyph> = {
  palette: PaletteIcon,
  globe: GlobeIcon,
  sort: SortIcon,
  layout: LayoutIcon,
  thread: ThreadIcon,
  density: DensityIcon,
  text: TextSizeIcon,
  bell: BellIcon,
  list: ListIcon,
  server: ServerIcon,
  signal: SignalIcon,
  presence: EyeIcon,
  ignore: BellOffIcon,
  key: KeyIcon,
};
