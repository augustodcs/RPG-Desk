import { useEffect, useState } from 'react';

export type ColorSchemePreference = 'system' | 'dark' | 'light';

const STORAGE_KEY = 'color-scheme';

function readStoredPreference(): ColorSchemePreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // Ignore storage restriction
  }
  return 'system';
}

function syncMetaElement(pref: ColorSchemePreference) {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) {
    meta.content = pref === 'system' ? 'light dark' : pref;
  }
}

export function useColorSchemePreference() {
  const [preference, setPreferenceState] = useState<ColorSchemePreference>(() =>
    readStoredPreference()
  );
  const [systemIsDark, setSystemIsDark] = useState<boolean>(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : true
  );

  useEffect(() => {
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e: MediaQueryListEvent) => setSystemIsDark(e.matches);
    mql.addEventListener('change', onChange);

    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY) {
        const next = readStoredPreference();
        setPreferenceState(next);
        syncMetaElement(next);
      }
    };
    window.addEventListener('storage', onStorage);

    return () => {
      mql.removeEventListener('change', onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  function setPreference(next: ColorSchemePreference) {
    setPreferenceState(next);
    syncMetaElement(next);
    try {
      if (next === 'system') {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, next);
      }
    } catch {
      // Theme still applied to <meta> even if localStorage is unavailable
    }
  }

  return { preference, setPreference, systemIsDark };
}
