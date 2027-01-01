import { z } from 'zod';
import type { WebContents } from 'electron';
import { IPC_CHANNELS } from '@shared/ipc';
import type { LiveBatch } from '@shared/types';
import type { Router } from '../router.ts';
import { NonEmpty, zodValidator } from '../validators.ts';
import type { LiveTailService } from '../../services/LiveTailService.ts';

const StartInput = z.object({
  streamId: z.string().uuid(),
  connectionId: NonEmpty,
  dbName: NonEmpty,
  collection: NonEmpty,
  filter: z.string(),
});
const StopInput = z.object({ streamId: z.string().uuid() });

export function registerLiveChannels(router: Router, svc: LiveTailService): void {
  router.register(IPC_CHANNELS.liveStart, zodValidator(StartInput), (input) => svc.start(input));
  router.register(IPC_CHANNELS.liveStop, zodValidator(StopInput), ({ streamId }) => svc.stop(streamId));
}

/** Pushes a batch to the window, next to the channel it uses. */
export function makeLiveEmitter(getWebContents: () => WebContents | null): (batch: LiveBatch) => void {
  return (batch) => {
    const wc = getWebContents();
    if (!wc || wc.isDestroyed()) return;
    wc.send(IPC_CHANNELS.liveEvent, batch);
  };
}
