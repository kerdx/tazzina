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
  'common.crash.title': 'Qualcosa si è rotto',
  'common.crash.body':
    "La finestra si è svuotata perché un pezzo dell'interfaccia è fallito. L'errore è qui sotto: con quello si riparte.",
  'common.crash.reload': 'Ricarica',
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
  'common.crash.title': 'Something broke',
  'common.crash.body':
    'The window emptied because a piece of the interface failed. The error below is what to report.',
  'common.crash.reload': 'Reload',
};

export const common = { it, en };
