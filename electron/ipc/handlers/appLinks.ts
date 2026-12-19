import { z } from 'zod';
import { IPC_CHANNELS } from '@shared/ipc';
import type { Router } from '../router.ts';
import { zodValidator } from '../validators.ts';
import type { AppLinkInbox } from '../../links/appLinkInbox.ts';

const NoInput = z.undefined().or(z.null()).or(z.object({}).strict());

/**
 * `app:takePendingLink` (X32 §4): the renderer takes the link main holds.
 * The link was parsed when it arrived; the renderer gets the parsed target
 * or `{ kind: 'invalid' }`, never the text.
 */
export function registerAppLinkChannels(router: Router, inbox: Pick<AppLinkInbox, 'take'>): void {
  router.register(IPC_CHANNELS.appTakePendingLink, zodValidator(NoInput), async () => inbox.take());
}
