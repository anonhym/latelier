import { api } from '../../../api/atelier';
import { SaveDialog } from '../SaveDialog';
import type { SavedQuery, Stage } from '@shared/types';

interface Props {
  connectionId: string;
  dbName: string;
  collection: string;
  stages: Stage[];
  initialName?: string;
  onClose: () => void;
  onSaved: (saved: SavedQuery) => void;
}

export function SavePipelineModal({ connectionId, dbName, collection, stages, initialName, onClose, onSaved }: Props) {
  return (
    <SaveDialog
      noun="pipeline"
      placeholder="e.g. monthly totals by account"
      initialName={initialName}
      create={({ name, description }) =>
        api.saved.create({
          connectionId,
          dbName,
          collection,
          kind: 'aggregation',
          name,
          payload: { kind: 'aggregation', stages, description },
        })
      }
      onClose={onClose}
      onSaved={onSaved}
    />
  );
}
