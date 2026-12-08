import { useEffect, useState } from 'react';
import type { LocalVersion } from '@shared/types';

const KEY = 'hoshino.selectedVersion';
const LEGACY_KEY = 'moonlight.selectedVersion';

export function useSelectedVersion(versions: LocalVersion[]) {
  const [selected, setSelected] = useState<string>(
    () => localStorage.getItem(KEY) || localStorage.getItem(LEGACY_KEY) || '',
  );

  useEffect(() => {
    if (versions.length === 0) {
      if (selected) setSelected('');
      return;
    }
    if (!versions.some((v) => v.id === selected)) {
      setSelected(versions[0].id);
      localStorage.setItem(KEY, versions[0].id);
    }
  }, [versions, selected]);

  const select = (id: string) => {
    setSelected(id);
    if (id) localStorage.setItem(KEY, id);
  };

  return { selected, select };
}
