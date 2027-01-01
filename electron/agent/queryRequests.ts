import type { AgentQueryKind, AgentQueryRequest, AgentQueryRequestSeed } from '@shared/types';
import {
  MAX_OPEN_QUERY_REQUESTS,
  MAX_OPEN_QUERY_REQUESTS_PER_AGENT,
  MAX_QUERY_REQUESTS_PER_HOUR,
  OPENED_QUERY_MEMORY_MS,
} from './agentLimits.ts';
import { AgentToolError } from './errorMap.ts';
import { ejsonStringify, safeEjsonParse } from '../mongo/ejson.ts';

/** Who files a request: the session and the names the user knows it by. */
export interface QueryRequestAuthor {
  sessionId: string;
  /** The Agent: what the limits and the memory of declines are kept by, across its sessions. */
  tokenId: string;
  tokenName: string | null;
  clientName: string | null;
  /** The session's folder in display form, or null. */
  folder: string | null;
}

/** What a request asks the user to look at, as checked by the tool. */
export interface QueryRequestInput {
  connectionId: string;
  connectionName: string;
  database: string;
  collection: string;
  kind: AgentQueryKind;
  /** The query parts as the Agent sent them: for a find its filter, projection, sort, limit and skip, for an aggregate its pipeline. */
  parts: Record<string, unknown>;
  reason: string | null;
}

/** What filing decided, before anything is held: `add` files it, and is absent when nothing new is to be filed. */
export interface QueryRequestPlan {
  id: string;
  /** The user opened this query a moment ago; `id` is the request they opened. */
  opened?: true;
  add?: () => void;
}

interface Entry {
  request: AgentQueryRequest;
  tokenId: string;
  key: string;
  /** The query parts as JSON text, kept out of the state the renderer is pushed. */
  partsJson: string;
}

const LOGICAL_OPERATORS = new Set(['$and', '$or', '$nor']);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function byKey(doc: Record<string, unknown>, map: (key: string, value: unknown) => unknown = (_, v) => v): Record<string, unknown> {
  const keys = Object.keys(doc).sort((a, b) => a.localeCompare(b));
  return Object.fromEntries(keys.map((k) => [k, map(k, doc[k])]));
}

/**
 * A filter with the key order that doesn't change its meaning removed: its
 * fields, the clauses of `$and`/`$or`/`$nor` and operator objects. A literal
 * subdocument keeps its order, since MongoDB matches it exactly.
 */
function canonicalFilter(filter: unknown): unknown {
  if (!isObject(filter)) return filter;
  // A `$comment` changes nothing a query matches.
  const matching = Object.fromEntries(Object.entries(filter).filter(([key]) => key !== '$comment'));
  return byKey(matching, (key, value) => {
    if (LOGICAL_OPERATORS.has(key) && Array.isArray(value)) return value.map(canonicalFilter);
    return canonicalCondition(value);
  });
}

function canonicalCondition(value: unknown): unknown {
  if (!isObject(value) || !Object.keys(value).every((k) => k.startsWith('$'))) return value;
  return byKey(value, (key, operand) => {
    if (key === '$not') return canonicalCondition(operand);
    return key === '$elemMatch' ? canonicalFilter(operand) : operand;
  });
}

/** One spelling for a value Extended JSON can write several ways, as `5` and `{"$numberInt": "5"}`. */
function oneSpelling(value: unknown): unknown {
  // Shape-exact revival: `{"$date": …, "kept": 1}` is a subdocument, not a date that loses `kept`.
  return JSON.parse(ejsonStringify(safeEjsonParse(JSON.stringify(value))));
}

/** A find's parts as one query: no `limit`, and an empty or zero part reads as absent. A sort keeps its order. */
function canonicalFind({ filter, projection, sort, skip }: Record<string, unknown>): unknown[] {
  const present = (doc: unknown) => (isObject(doc) && Object.keys(doc).length > 0 ? doc : null);
  const shown = present(projection);
  // `true` and `false` include and exclude as `1` and `0` do.
  const included = shown && byKey(shown as Record<string, unknown>, (_, v) => (typeof v === 'boolean' ? Number(v) : v));
  return [canonicalFilter(oneSpelling(filter ?? {})), included && oneSpelling(included), present(sort) && oneSpelling(sort), skip || 0];
}

function canonicalPipeline(pipeline: unknown): unknown {
  if (!Array.isArray(pipeline)) return pipeline;
  return pipeline.map((stage) => {
    const spelt = oneSpelling(stage);
    return isObject(spelt) && '$match' in spelt ? { ...spelt, $match: canonicalFilter(spelt.$match) } : spelt;
  });
}

/**
 * The same query: the target, the kind and the normalized parts. The reason is
 * not part of it. NUL separates the names, which a name can never hold.
 */
export function queryRequestKey(input: Pick<QueryRequestInput, 'connectionId' | 'database' | 'collection' | 'kind' | 'parts'>): string {
  const query = input.kind === 'find' ? canonicalFind(input.parts) : canonicalPipeline(input.parts.pipeline);
  return [input.connectionId, input.database, input.collection, input.kind, JSON.stringify(query)].join('\u0000');
}

export const AGENT_QUERY_LIMIT_MESSAGE = `This Agent already has ${MAX_OPEN_QUERY_REQUESTS_PER_AGENT} queries waiting for the user across its sessions. Wait until the user opens or declines some of them.`;
export const HOURLY_QUERY_LIMIT_MESSAGE = `This Agent filed ${MAX_QUERY_REQUESTS_PER_HOUR} queries in the last hour. Wait before showing another.`;

const memoKey = (tokenId: string, key: string) => `${tokenId}\u0000${key}`;

/**
 * Query requests (X28 §4.4, X30 §20), in memory only: an Agent asked the user
 * to look at a query in a pre-filled, unrun tab. Pure bookkeeping with an
 * injected clock and id source; the service tells it when a session ended or a
 * Connection stopped being shared, and the user's Open and Decline.
 */
export class QueryRequests {
  private entries = new Map<string, Entry>();
  /** Agent and query the user declined: refused until the app restarts. */
  private declined = new Set<string>();
  /** Agent and query the user opened, for `OPENED_QUERY_MEMORY_MS`. */
  private opened = new Map<string, { id: string; at: number }>();
  /** When each Agent's requests of the last hour were filed. */
  private filed = new Map<string, number[]>();
  private now: () => number;
  private newId: () => string;

  constructor(now: () => number, newId: () => string) {
    this.now = now;
    this.newId = newId;
  }

  /**
   * Decides what a `show_query` call files, in X28 §4.4's order: a declined
   * query is refused, the same open or just-opened query returns its id with
   * nothing to add, and a request past a limit is refused. Holds nothing until
   * `add` runs, which the runner calls once the call's row is written.
   */
  plan(author: QueryRequestAuthor, input: QueryRequestInput): QueryRequestPlan {
    const key = queryRequestKey(input);
    const { tokenId } = author;
    const memo = memoKey(tokenId, key);
    if (this.declined.has(memo)) throw new AgentToolError('QUERY_DECLINED');
    let inSession = 0;
    let ofAgent = 0;
    for (const entry of this.entries.values()) {
      if (entry.tokenId === tokenId) ofAgent += 1;
      if (entry.request.sessionId !== author.sessionId) continue;
      if (entry.key === key) return { id: entry.request.id };
      inSession += 1;
    }
    const now = this.now();
    this.forgetLapsed(now);
    const opened = this.opened.get(memo);
    if (opened) return { id: opened.id, opened: true };
    if (inSession >= MAX_OPEN_QUERY_REQUESTS) throw new AgentToolError('QUERY_LIMIT');
    if (ofAgent >= MAX_OPEN_QUERY_REQUESTS_PER_AGENT) throw new AgentToolError('QUERY_LIMIT', AGENT_QUERY_LIMIT_MESSAGE);
    const lastHour = (this.filed.get(tokenId) ?? []).filter((at) => now - at < 60 * 60 * 1000);
    if (lastHour.length >= MAX_QUERY_REQUESTS_PER_HOUR) throw new AgentToolError('QUERY_LIMIT', HOURLY_QUERY_LIMIT_MESSAGE);
    const id = this.newId();
    const request: AgentQueryRequest = {
      id,
      sessionId: author.sessionId,
      tokenName: author.tokenName,
      clientName: author.clientName,
      folder: author.folder,
      connectionId: input.connectionId,
      connectionName: input.connectionName,
      database: input.database,
      collection: input.collection,
      kind: input.kind,
      reason: input.reason,
      createdAt: new Date(now).toISOString(),
    };
    return {
      id,
      add: () => {
        this.entries.set(id, { request, tokenId, key, partsJson: JSON.stringify(input.parts) });
        this.filed.set(tokenId, [...lastHour, now]);
      },
    };
  }

  /** The user opened it: it goes, and what the tab is filled with comes back. Null when it is not open. With `keep` it stays. */
  open(id: string, keep = false): AgentQueryRequestSeed | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (!keep) {
      this.entries.delete(id);
      const now = this.now();
      this.forgetLapsed(now);
      this.opened.set(memoKey(entry.tokenId, entry.key), { id, at: now });
    }
    const { kind, connectionId, database, collection } = entry.request;
    return { kind, connectionId, database, collection, request: entry.partsJson };
  }

  /**
   * The user declined it: it goes, with the same query the Agent's other
   * sessions filed, and the Agent cannot file it again. Returns whether one went.
   */
  decline(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    const memo = memoKey(entry.tokenId, entry.key);
    this.declined.add(memo);
    for (const [other, { tokenId, key }] of this.entries) {
      if (memoKey(tokenId, key) === memo) this.entries.delete(other);
    }
    return true;
  }

  /** The session's Agent was renamed: its requests show the new name. Returns whether one changed. */
  renameSession(sessionId: string, tokenName: string): boolean {
    let renamed = false;
    for (const entry of this.entries.values()) {
      if (entry.request.sessionId === sessionId) {
        entry.request = { ...entry.request, tokenName };
        renamed = true;
      }
    }
    return renamed;
  }

  /** The session ended: its requests go. Returns whether one went. */
  endSession(sessionId: string): boolean {
    return this.removeWhere((r) => r.sessionId === sessionId);
  }

  /** The Connection was unshared, edited to point elsewhere or deleted. Returns whether a request went. */
  endConnection(connectionId: string): boolean {
    return this.removeWhere((r) => r.connectionId === connectionId);
  }

  /** Oldest first, the order they were filed in. Copies: a caller cannot change what is held here. */
  list(): AgentQueryRequest[] {
    return [...this.entries.values()].map((e) => ({ ...e.request }));
  }

  /** Each key holds a whole query, so a lapsed one is dropped, not only ignored. */
  private forgetLapsed(now: number): void {
    for (const [memo, { at }] of this.opened) {
      if (now - at >= OPENED_QUERY_MEMORY_MS) this.opened.delete(memo);
    }
  }

  private removeWhere(test: (r: AgentQueryRequest) => boolean): boolean {
    let removed = false;
    for (const [id, entry] of this.entries) {
      if (test(entry.request)) {
        this.entries.delete(id);
        removed = true;
      }
    }
    return removed;
  }
}
