import { z } from 'zod';
import { IPC_CHANNELS } from '@shared/ipc';
import type { Router } from '../router.ts';
import { NonEmpty, SettingOwnerSchema, zodValidator } from '../validators.ts';
import type { NotesService } from '../../services/NotesService.ts';

// The schemas only bound what crosses the wire; the service trims the text,
// holds it to 1 to 500 characters and checks the target, so a text or name the
// schema lets through but the service refuses crosses as VALIDATION either way.
const Name = z.string().min(1).max(255);
const FieldPath = z.string().max(4096);
const Text = z.string().max(4096);

// Every input is strict: an unknown key is a VALIDATION error, so a stray field
// (above all on the destructive deleteUnreviewed, whose payload is the user's
// confirmation) is refused rather than silently dropped.
// A namespace needs its Database: `collection` alone would answer a question nobody asked.
const ListInputSchema = z.strictObject({
  connectionId: NonEmpty,
  dbName: Name.optional(),
  collection: Name.optional(),
}).refine((i) => i.collection === undefined || i.dbName !== undefined, {
  message: 'dbName is required with collection',
});

const SetInputSchema = z.strictObject({
  owner: SettingOwnerSchema,
  dbName: Name,
  collection: Name.optional(),
  field: FieldPath.optional(),
  text: Text,
  allowDetected: z.boolean().optional(),
});

const OverrideInputSchema = z.strictObject({
  connectionId: NonEmpty,
  sharedNoteId: NonEmpty,
  patch: z.union([
    z.object({ text: Text, allowDetected: z.boolean().optional() }).strict(),
    z.object({ hidden: z.literal(true) }).strict(),
  ]),
});

const IdInputSchema = z.strictObject({ id: NonEmpty });
// `updatedAt` is the version the user was shown; main marks the Note only when it is still that one.
const ReviewInputSchema = z.strictObject({ id: NonEmpty, updatedAt: NonEmpty });
const ListUnreviewedInputSchema = z.strictObject({ tokenId: NonEmpty.optional() });
// `count` is the number the user confirmed: main deletes only when the Agent still has exactly that many.
const DeleteUnreviewedInputSchema = z.strictObject({ tokenId: NonEmpty, count: z.number().int().min(0) });
const CopyInputSchema = z.strictObject({
  connectionId: NonEmpty,
  dbName: Name,
  from: Name,
  to: Name,
});

export function registerNotesChannels(router: Router, svc: NotesService): void {
  router.register(IPC_CHANNELS.notesList, zodValidator(ListInputSchema), (input) => svc.list(input));

  router.register(IPC_CHANNELS.notesSet, zodValidator(SetInputSchema), (input) => svc.set(input));

  router.register(IPC_CHANNELS.notesOverride, zodValidator(OverrideInputSchema), (input) => svc.override(input));

  router.register(IPC_CHANNELS.notesResetToShared, zodValidator(IdInputSchema), ({ id }) => {
    svc.resetToShared(id);
    return undefined;
  });

  router.register(IPC_CHANNELS.notesDelete, zodValidator(IdInputSchema), ({ id }) => {
    svc.delete(id);
    return undefined;
  });

  router.register(IPC_CHANNELS.notesReview, zodValidator(ReviewInputSchema), ({ id, updatedAt }) => svc.review(id, updatedAt));

  router.register(
    IPC_CHANNELS.notesListUnreviewed,
    zodValidator(ListUnreviewedInputSchema),
    ({ tokenId }) => svc.listUnreviewedReport(tokenId),
  );

  router.register(
    IPC_CHANNELS.notesDeleteUnreviewed,
    zodValidator(DeleteUnreviewedInputSchema),
    ({ tokenId, count }) => svc.deleteUnreviewed(tokenId, count),
  );

  router.register(IPC_CHANNELS.notesCopyToCollection, zodValidator(CopyInputSchema), (input) => svc.copyToCollection(input));
}
