import React, { use } from 'react';
import { ActionIcon } from '@mantine/core';
import { I } from '../../../icons';
import { copyToClipboard } from '../../../utils/clipboard';
import { withFieldPath } from '../../../utils/copyOrigin';
import { isRecord } from '../../../utils/displayValue';
import { getDocId, getDocIdCopyText, getShownDocIdText } from './docId';
import { useCopyFormat } from './useCopyFormat';
import { CollectionWorkspaceScopeContext } from '../context';
import { useTimeZone } from '../../../state/timeZone';

/**
 * A row's visible id (W06 §8.4): plain monospace in the neutral text colour,
 * the full id as its tooltip, and a copy control that appears on hover or
 * focus. The control sits inside the row's own click target, so it stops the
 * click from reaching the row's expand handler.
 */
export function DocIdLabel({ doc }: { doc: unknown }) {
  const [shown, setShown] = React.useState(false);
  const timeZone = useTimeZone();
  const short = getDocId(doc, timeZone);
  const full = getShownDocIdText(doc, timeZone);
  const [copyFormat] = useCopyFormat();
  // Rendered inside a workspace, which names the tab the id is copied in; a bare render has none.
  const origin = use(CollectionWorkspaceScopeContext)?.meta;
  const hasId = isRecord(doc) && doc._id !== undefined && doc._id !== null;
  return (
    <span
      onMouseEnter={() => setShown(true)}
      onMouseLeave={() => setShown(false)}
      onFocus={() => setShown(true)}
      onBlur={() => setShown(false)}
      style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0, minWidth: 68 }}
    >
      <span
        title={full}
        style={{
          fontFamily: 'monospace',
          fontSize: 'var(--atelier-fs-xs)',
          color: 'var(--atelier-text)',
          fontWeight: 600,
        }}
      >
        {short}
      </span>
      {hasId && (
        <ActionIcon
          variant="subtle"
          color="gray"
          size={18}
          // Out of the Tab order: a page of rows must stay one tab stop, and the row's
          // `⋯` menu and ⌘⇧C already copy the id and the document by keyboard.
          tabIndex={-1}
          c="var(--atelier-text-muted)"
          aria-label={`Copy _id of document ${short}`}
          title="Copy _id"
          onClick={(e) => {
            e.stopPropagation();
            void copyToClipboard(getDocIdCopyText(doc, copyFormat), 'Document id copied to the clipboard.', withFieldPath(origin, '_id'));
          }}
          style={{ opacity: shown ? 1 : 0 }}
        >
          {I.copy}
        </ActionIcon>
      )}
    </span>
  );
}
