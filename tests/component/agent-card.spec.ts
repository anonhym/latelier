import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acceptsCards, CARD_HTML, CARD_MIME_TYPE, CARD_URI, cardContents, cardMeta } from '../../electron/agent/agentCard';
import { toolListEntries, AGENT_TOOLS } from '../../electron/agent/tools';
import { PROPOSED_TEXT } from '../../electron/agent/proposalTools';

const ID = '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';
const LINK = `latelier://proposal/${ID}`;
const ui = (mimeTypes: unknown) => ({ extensions: { 'io.modelcontextprotocol/ui': { mimeTypes } } });

describe('which clients get the card (X32 §7.1)', () => {
  it('only a client that declares MCP App cards of this type', () => {
    expect(acceptsCards(ui([CARD_MIME_TYPE]))).toBe(true);
    for (const no of [undefined, null, {}, { extensions: null }, { extensions: {} }, ui(undefined), ui('text/html;profile=mcp-app'), ui([]), ui(['text/html'])]) {
      expect(acceptsCards(no)).toBe(false);
    }
  });

  it('only the tools whose result ends with a link, and only when asked', () => {
    expect(toolListEntries(AGENT_TOOLS, true).filter((t) => t._meta).map((t) => t.name).sort((a, b) => a.localeCompare(b))).toEqual([
      'propose_reference_rule',
      'show_query',
    ]);
    expect(toolListEntries(AGENT_TOOLS).some((t) => '_meta' in t)).toBe(false);
    expect(cardMeta('show_query')).toEqual({ _meta: { ui: { resourceUri: CARD_URI, visibility: ['model'] } } });
    expect(cardContents()).toMatchObject({ uri: CARD_URI, mimeType: CARD_MIME_TYPE });
  });
});

/** Runs the card's own page and script against a fake host window. */
describe('the card', () => {
  type Message = { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown };
  let sent: Message[];
  let receive: (data: unknown, source?: unknown) => void;
  const parent = { postMessage: (m: Message) => sent.push(m) };
  const $ = (id: string) => document.getElementById(id)!;
  const notify = (method: string, params: unknown) => receive({ jsonrpc: '2.0', method, params });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const resultOf = (text: string, extra = {}) => notify('ui/notifications/tool-result', { content: [{ type: 'text', text }], ...extra });

  beforeEach(async () => {
    sent = [];
    const body = /<body>([\s\S]*)<script>([\s\S]*)<\/script>/.exec(CARD_HTML)!;
    document.body.innerHTML = body[1]!;
    const win = {
      parent,
      addEventListener: (_type: string, cb: (e: unknown) => void) => {
        receive = (data, source = parent) => cb({ data, source });
      },
    };
    class Observer {
      private readonly cb: () => void;
      constructor(cb: () => void) { this.cb = cb; }
      observe() { this.cb(); }
    }
    // The card is a page of its own, so its script can only be run from its text.
     
    new Function('window', 'ResizeObserver', body[2]!)(win, Observer);
    receive({ jsonrpc: '2.0', id: sent[0]!.id, result: { hostContext: { theme: 'dark' } } });
    await flush();
  });
  afterEach(() => {
    document.body.innerHTML = '';
    delete document.documentElement.dataset.theme;
    vi.restoreAllMocks();
  });

  it('greets the host, takes its theme and reports its size', () => {
    expect(sent.map((m) => m.method)).toEqual(['ui/initialize', 'ui/notifications/initialized', 'ui/notifications/size-changed']);
    expect(document.documentElement.dataset.theme).toBe('dark');
  });

  it('names the pair and opens the Proposal on a click, never before it', async () => {
    notify('ui/notifications/tool-input', { arguments: { sourceCollection: 'orders', sourceField: 'customerId', targetCollection: 'customers' } });
    resultOf(`${PROPOSED_TEXT}\n{"proposalId":"${ID}"}\nOpen in L'Atelier: ${LINK}`);
    expect($('title').textContent).toBe('orders.customerId → customers._id');
    expect($('note').textContent).toBe('Proposed. Nothing changes until you accept it.');
    expect($('open').hidden).toBe(false);
    expect(sent.some((m) => m.method === 'ui/open-link')).toBe(false);

    $('open').click();
    expect(sent.at(-1)).toMatchObject({ method: 'ui/open-link', params: { url: LINK } });
  });

  it('takes the app\'s own link, not one written into a name before it', () => {
    resultOf(`Opened a query on ${LINK.replace(ID, '00000000-0000-4000-8000-000000000000')}.\nOpen in L'Atelier: ${LINK}`);
    $('open').click();
    expect(sent.at(-1)).toMatchObject({ params: { url: LINK } });
  });

  it('draws the names an Agent sent as text', () => {
    notify('ui/notifications/tool-input', { arguments: { kind: 'find', database: 'shop', collection: '<img src=x onerror=alert(1)>' } });
    expect($('title').textContent).toBe('Query on shop.<img src=x onerror=alert(1)>');
    expect($('title').children).toHaveLength(0);
  });

  it.each([
    ['a refused call', 'Refused.', { isError: true }],
    ['another scheme', 'Open: https://example.com/proposal/' + ID, {}],
    ['a link that carries names', 'latelier://collection/c/shop/orders', {}],
  ])('offers no button for %s', (_what, text, extra) => {
    resultOf(text, extra);
    expect($('open').hidden).toBe(true);
  });

  it('gives the link to copy when the host will not open it, and not when the user said no', async () => {
    resultOf(LINK.replace('proposal', 'session'));
    $('open').click();
    receive({ jsonrpc: '2.0', id: sent.at(-1)!.id, error: { code: -32000, message: 'Link opening denied by user' } });
    await flush();
    expect($('fallback').hidden).toBe(true);

    $('open').click();
    receive({ jsonrpc: '2.0', id: sent.at(-1)!.id, error: { code: -32000, message: 'Invalid URL' } });
    await flush();
    expect($('fallback').hidden).toBe(false);
    expect($('link').textContent).toBe(LINK.replace('proposal', 'session'));
  });

  it('ignores a message that is not from its host, and answers the host\'s teardown', () => {
    receive({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: { content: [{ type: 'text', text: LINK }] } }, {});
    expect($('open').hidden).toBe(true);
    receive({ jsonrpc: '2.0', id: 77, method: 'ui/resource-teardown', params: {} });
    expect(sent.at(-1)).toMatchObject({ id: 77, result: {} });
  });
});
