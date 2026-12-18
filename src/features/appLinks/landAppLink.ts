import type { ConnectionSummary, ReceivedAppLink } from '@shared/types';
import type { AgentsPage } from '../agents/agentsPage';
import { isLinkableNamespace } from './linkNamespace';

/** What a link that points at nothing here says, whatever it named (X32 §6). Fixed text: nothing of the link is repeated. */
export const NOWHERE_MESSAGE = "This L'Atelier link does not point to anything here.";

/** The notice for a collection link whose Connection is not open: the link shows the Connection, it never opens it. */
export function closedCollectionMessage(database: string, collection: string): string {
  return `Open the Connection to see ${database}.${collection}.`;
}

/** What landing a link needs from the Workspace. Each check reads app state only; none reaches a database. */
export interface AppLinkLanding {
  connections: readonly ConnectionSummary[];
  /** Databases mode, with the Connection expanded and revealed in the navigator. Never connects. */
  revealConnection: (connectionId: string) => void;
  /** Databases mode and the collection's tab, reused when it has one, shown and not run. */
  openCollection: (target: { connectionId: string; database: string; collection: string }) => void;
  /** Agents mode, on a page. */
  showAgentsPage: (page: AgentsPage) => void;
  /** Whether the Agent Read Log has the session: its page's label, or null. */
  findSession: (sessionId: string) => Promise<{ tokenId: string | null; tokenName: string | null } | null>;
  /** Whether a Proposal is open, so Needs you can show it. */
  proposalIsOpen: (proposalId: string) => Promise<boolean>;
  info: (message: string) => void;
  error: (message: string) => void;
}

/**
 * Takes the user where a `latelier://` link points (X32 §6). It only
 * navigates: a closed Connection stays closed, nothing runs, nothing is
 * changed, and a link that points at nothing says so and does nothing else.
 */
export async function landAppLink(link: ReceivedAppLink, to: AppLinkLanding): Promise<void> {
  switch (link.kind) {
    case 'connection': {
      if (!to.connections.some((c) => c.id === link.connectionId)) return to.error(NOWHERE_MESSAGE);
      return to.revealConnection(link.connectionId);
    }
    case 'collection': {
      // A namespace no Agent may read is not one a link may show, open Connection or not.
      if (!isLinkableNamespace(link.database, link.collection)) return to.error(NOWHERE_MESSAGE);
      const conn = to.connections.find((c) => c.id === link.connectionId);
      if (conn === undefined) return to.error(NOWHERE_MESSAGE);
      if (conn.status === 'connected') {
        return to.openCollection({ connectionId: link.connectionId, database: link.database, collection: link.collection });
      }
      to.revealConnection(link.connectionId);
      return to.info(closedCollectionMessage(link.database, link.collection));
    }
    case 'proposal': {
      if (!(await to.proposalIsOpen(link.proposalId))) return to.error(NOWHERE_MESSAGE);
      return to.showAgentsPage({ kind: 'home', proposalId: link.proposalId });
    }
    case 'session': {
      const session = await to.findSession(link.sessionId);
      if (session === null) return to.error(NOWHERE_MESSAGE);
      return to.showAgentsPage({ kind: 'session', sessionId: link.sessionId, tokenId: session.tokenId, agentName: session.tokenName });
    }
    case 'call':
      return to.showAgentsPage({ kind: 'activity', callId: link.callId });
    case 'invalid':
      return to.error(NOWHERE_MESSAGE);
  }
}
