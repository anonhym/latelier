import { AgentProposalStrip } from '../../../features/agents/AgentProposalStrip';
import { useCollectionWorkspace } from '../context';
import { PasteWarningStrip } from '../PasteWarningStrip';
import { ReferenceDiscoveryStrip } from '../ReferenceDiscoveryStrip';

/** The strips other features hang under the bar: paste warning, reference discovery, Agent proposal. */
export function QueryStrips() {
  const { meta } = useCollectionWorkspace();
  return (
    <>
      <PasteWarningStrip
        tabId={meta.tabId}
        connectionId={meta.connectionId}
        surfaces={['filter', 'sort', 'projection']}
      />
      <ReferenceDiscoveryStrip tabId={meta.tabId} />
      <AgentProposalStrip tabId={meta.tabId} connectionId={meta.connectionId} dbName={meta.dbName} collection={meta.collection} />
    </>
  );
}
