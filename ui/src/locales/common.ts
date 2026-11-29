// The words more than one area uses. Anything only one area says belongs there.
export const it = {
  'common.close': 'Chiudi',
  'common.done': 'Fatto',
  'common.cancel': 'Annulla',
  'common.settings': 'Impostazioni',
  'common.search': 'Cerca',
  'common.you': 'tu',
  'common.off': 'spento',
  'common.on': 'acceso',
} as const;

export const en: Record<keyof typeof it, string> = {
  'common.close': 'Close',
  'common.done': 'Done',
  'common.cancel': 'Cancel',
  'common.settings': 'Settings',
  'common.search': 'Search',
  'common.you': 'you',
  'common.off': 'off',
  'common.on': 'on',
};

export const common = { it, en };
