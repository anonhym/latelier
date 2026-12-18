import type { AgentCallFacets, AgentCallSummary } from '@shared/types';
import { deletedConnectionText } from './activityRow';

/**
 * The options of All activity's Connection and Tool filters (X30 §19.6), from
 * `agentAccess:list-call-facets` and the Connections the app holds. Names that
 * came from the log are untrusted text.
 */

export interface FilterOption {
  value: string;
  label: string;
}

const byLabel = (a: FilterOption, b: FilterOption) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value);

/**
 * Every Connection that has a call or still exists, by name. One the log holds
 * and the app no longer does reads by the name on its newest row, marked
 * "(deleted)", so its calls can still be filtered. `selected` is always
 * offered, so a select opened on a Connection nothing else lists shows it
 * rather than another one.
 */
export function connectionOptions(
  facets: AgentCallFacets['connections'],
  live: ReadonlyArray<{ id: string; name: string }>,
  selected: string | undefined,
): FilterOption[] {
  const options = new Map<string, string>();
  for (const c of live) options.set(c.id, c.name);
  const liveIds = new Set(live.map((c) => c.id));
  for (const f of facets) {
    if (liveIds.has(f.id)) continue;
    options.set(f.id, f.name ? `${f.name} (deleted)` : deletedConnectionText(f.id));
  }
  if (selected !== undefined && !options.has(selected)) options.set(selected, deletedConnectionText(selected));
  return [...options].map(([value, label]) => ({ value, label })).sort(byLabel);
}

/**
 * Every Agent that has a call or still exists, by name. One the log holds and
 * the app no longer does reads "(revoked)" when the log's facet says so, so its calls can still be isolated.
 * A live Agent reads by its current name. `selected` is always offered.
 */
export function agentOptions(
  facets: AgentCallFacets['agents'],
  live: ReadonlyArray<{ id: string; name: string }>,
  selected: string | undefined,
): FilterOption[] {
  const options = new Map<string, string>();
  for (const t of live) options.set(t.id, t.name);
  const liveIds = new Set(live.map((t) => t.id));
  for (const f of facets) {
    if (liveIds.has(f.id)) continue;
    options.set(f.id, `${f.name ?? `Agent ${f.id.slice(0, 8)}`}${f.revoked ? ' (revoked)' : ''}`);
  }
  if (selected !== undefined && !options.has(selected)) options.set(selected, deletedAgentText(selected));
  return [...options].map(([value, label]) => ({ value, label })).sort(byLabel);
}

/** What an Agent with no name on its rows reads as: its short id, marked revoked. */
function deletedAgentText(id: string): string {
  return `Agent ${id.slice(0, 8)} (revoked)`;
}

/** The tools the log holds, sorted, with `selected` always offered. */
export function toolOptions(tools: AgentCallFacets['tools'], selected: string | undefined): FilterOption[] {
  const names = new Set(tools);
  if (selected !== undefined) names.add(selected);
  return [...names].map((name) => ({ value: name, label: name })).sort(byLabel);
}

/** Whether a call names a tool or a Connection the facets do not list yet, so the filters' options are out of date. An Agent counts too. */
export function namesUnseenFacet(call: Pick<AgentCallSummary, 'tool' | 'connectionId' | 'tokenId'>, facets: AgentCallFacets): boolean {
  if (!facets.tools.includes(call.tool)) return true;
  if (call.connectionId !== null && !facets.connections.some((c) => c.id === call.connectionId)) return true;
  return call.tokenId !== null && !facets.agents.some((a) => a.id === call.tokenId);
}
