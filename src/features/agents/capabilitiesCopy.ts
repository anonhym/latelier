/** What Setup & capabilities says an Agent can and cannot do (X30 §7), in X30's groups. */
export const TOOL_GROUPS: ReadonlyArray<{ title: string; tools: ReadonlyArray<{ names: string[]; desc: string }> }> = [
  {
    title: 'Explore',
    tools: [
      { names: ['list_connections'], desc: 'Shared Connections by name — never a host or URI. Closed ones show as unavailable.' },
      { names: ['describe_database'], desc: 'A database in one call: each collection with its Note, estimated count and references. Samples nothing.' },
      { names: ['describe_collection'], desc: 'Everything about a collection in one call: its Note, fields, references, indexes and sizes.' },
      { names: ['search_catalog'], desc: 'Finds a database, collection or field by name, Note or reference. Reads no documents.' },
      { names: ['list_databases'], desc: 'Databases, minus admin, local and config.' },
      { names: ['list_collections'], desc: 'Collections and views, minus system.*' },
      { names: ['list_indexes'], desc: 'Index names, keys and options.' },
      { names: ['collection_schema'], desc: 'Field paths, types and how often each appears in a sample. No values.' },
      { names: ['collection_stats'], desc: "Collection stats: document count, sizes and each index's size. Not a view." },
      { names: ['server_info'], desc: 'Server info: the version, storage engines and whether it is standalone, a replica set or sharded. No host or port.' },
    ],
  },
  {
    title: 'Read',
    tools: [
      { names: ['find'], desc: 'Filter, projection, sort, limit, skip — nothing else.' },
      { names: ['count'], desc: 'Exact with a filter; an estimate without one, labelled so.' },
      { names: ['distinct'], desc: 'Distinct values of one field, at most 1,000, with a filter if you give one.' },
      { names: ['aggregate'], desc: 'Read-only stages only. $out, $merge, $search and admin stages are refused.' },
    ],
  },
  {
    title: 'Check',
    tools: [{ names: ['explain_find', 'explain_aggregate'], desc: 'The query plan only — never runs the query.' }],
  },
  {
    title: 'Relations',
    tools: [
      { names: ['list_references'], desc: 'Your Reference Rules: which field points at which collection.' },
      { names: ['suggest_references'], desc: "Likely references found by sampling, using the app's auto-detect." },
    ],
  },
  {
    title: 'Propose',
    tools: [
      {
        names: ['propose_reference_rule'],
        desc: 'Creates a Proposal for you to review — never a rule. Nothing changes until you accept it.',
      },
      {
        names: ['submit_notes'],
        desc: 'Proposes Notes on a database, collection or field for you to review, or saves them marked Unreviewed if you allowed it. Nothing waiting is in effect until you accept it.',
      },
      { names: ['get_proposal'], desc: 'Read the status of a Proposal or a Note Proposal it filed, and for Notes which lines were saved or declined.' },
      { names: ['list_proposals'], desc: 'List the Proposals it filed, with what you decided.' },
    ],
  },
  {
    title: 'Show',
    tools: [
      {
        names: ['show_query'],
        desc: 'Asks you to look at a query in a tab it fills but never runs. You open it or decline it; nothing runs until you do.',
      },
    ],
  },
];

export const LIMITS: ReadonlyArray<{ value: string; caption: string }> = [
  { value: '50 / 200', caption: 'documents by default / at most' },
  { value: '64 KiB', caption: 'per answer by default (up to 1 MiB on request), cut cleanly and labelled' },
  { value: '10 s', caption: 'per operation' },
  // Pinned to electron/agent/agentLimits.ts by a unit test: the renderer cannot import it.
  { value: '2 + 16', caption: 'running + waiting per Connection (15 s at most), then BUSY' },
];

export const NEVER: readonly string[] = [
  'Write to a database',
  'See a host, URI or credential',
  'Open a Connection',
  'Run $out or $merge',
  'Read admin, local, config or system.*',
];

export const PROMPTS: readonly string[] = [
  'Which collections in Local dev reference customers?',
  'How many orders failed yesterday on Local dev?',
  'Propose Reference Rules for shop.orders',
];
