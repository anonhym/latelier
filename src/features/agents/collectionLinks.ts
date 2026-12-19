import React from 'react';

/** Where an Agent surface's "open the collection" lands: a Connection, a database and a collection. */
export interface CollectionTarget {
  connectionId: string;
  database: string;
  collection: string;
}

/** What the Agents tab hands every surface that links to a collection (X30 §5.2, §8). */
export interface CollectionLinks {
  /** Opens the collection's tab, or brings the one it has forward. Never runs anything. */
  open: (target: CollectionTarget) => void;
  /** A collection opens only on a Connection that is open. */
  isConnectionOpen: (connectionId: string) => boolean;
}

/** Said on a link that cannot act yet, and read by a screen reader as its reason. */
export const OPEN_CONNECTION_FIRST = 'Open the Connection first';

/** With no provider (a surface mounted alone) every link is held. */
const NONE: CollectionLinks = { open: () => undefined, isConnectionOpen: () => false };

export const CollectionLinksContext = React.createContext<CollectionLinks>(NONE);

export function useCollectionLinks(): CollectionLinks {
  return React.useContext(CollectionLinksContext);
}
