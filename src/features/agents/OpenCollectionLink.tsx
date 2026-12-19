import { Button, UnstyledButton } from '@mantine/core';
import { OPEN_CONNECTION_FIRST, useCollectionLinks, type CollectionTarget } from './collectionLinks';

/**
 * Opens a collection from an Agent surface. When its Connection is not open it
 * stays in the tab order and says why (`aria-disabled`, not `disabled`, which
 * would drop it from the keyboard and from hover) and acts on nothing.
 */
export function OpenCollectionLink({
  target,
  label,
  title,
  look,
}: {
  target: CollectionTarget;
  label: string;
  /** What hovering says while the link can act. */
  title: string;
  look: 'button' | 'link';
}) {
  const links = useCollectionLinks();
  const held = !links.isConnectionOpen(target.connectionId);
  const common = {
    'aria-disabled': held || undefined,
    'data-disabled': held || undefined,
    title: held ? OPEN_CONNECTION_FIRST : title,
    onClick: () => {
      if (!held) links.open(target);
    },
  };
  return look === 'button' ? (
    <Button size="compact-sm" variant="default" {...common}>
      {label}
    </Button>
  ) : (
    <UnstyledButton
      {...common}
      style={{ font: 'inherit', textDecoration: 'underline', textUnderlineOffset: 2, cursor: held ? 'not-allowed' : 'pointer', opacity: held ? 0.6 : 1 }}
    >
      {label}
    </UnstyledButton>
  );
}
