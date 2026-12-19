import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import { onFamilyChanged } from './familyChanged';

/**
 * The Connection Family a Connection belongs to, or `null` for none. Surfaces
 * that save a setting use it to decide whether the setting is shared by default.
 * `null` while loading and when the read fails: a surface then saves locally,
 * the same as for a Connection with no Family.
 */
export function useConnectionFamily(connectionId: string): { id: string; name: string } | null {
  // Held with the Connection it was read for, so another Connection's Family never stands in for this one's while it loads or if the read fails.
  const [read, setRead] = React.useState<{ connectionId: string; family: { id: string; name: string } | null } | null>(null);
  React.useEffect(() => {
    let live = true;
    // Only the newest read may settle, so a slow answer from before a join cannot undo it.
    let latest = 0;
    const load = () => {
      const mine = ++latest;
      api.families
        .list()
        .then((all) => {
          if (!live || mine !== latest) return;
          const family = all.find((f) => f.memberIds.includes(connectionId));
          setRead({ connectionId, family: family ? { id: family.id, name: family.name } : null });
        })
        .catch((err) => {
          if (live && mine === latest) setRead({ connectionId, family: null });
          logFailure('family list', err);
        });
    };
    load();
    // A join, a leave or a delete happens in a dialog elsewhere; the Family this Connection is in changes under a mounted reader.
    const off = onFamilyChanged(load);
    return () => {
      live = false;
      off();
    };
  }, [connectionId]);
  return read?.connectionId === connectionId ? read.family : null;
}
