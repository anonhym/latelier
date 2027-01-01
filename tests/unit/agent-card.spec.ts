import { describe, expect, it } from 'vitest';
import { acceptsCards, cardContents, cardMeta, CARD_HTML, CARD_MIME_TYPE, CARD_URI } from '../../electron/agent/agentCard';

// X32 §7.1. What the page itself does is covered in tests/component/agent-card.spec.ts.
describe('the Agent card contract (X32 §7.1)', () => {
  it('reads card support only from the MCP Apps extension with the HTML profile', () => {
    const ui = (value: unknown) => ({ extensions: { 'io.modelcontextprotocol/ui': value } });
    expect(CARD_MIME_TYPE).toBe('text/html;profile=mcp-app');
    expect(acceptsCards(ui({ mimeTypes: ['text/html;profile=mcp-app'] }))).toBe(true);
    for (const no of [
      undefined,
      null,
      'x',
      [],
      {},
      { extensions: null },
      { extensions: [] },
      { extensions: {} },
      { extensions: { other: { mimeTypes: [CARD_MIME_TYPE] } } },
      ui(null),
      ui([]),
      ui({}),
      ui({ mimeTypes: CARD_MIME_TYPE }),
      ui({ mimeTypes: ['text/html'] }),
    ]) {
      expect(acceptsCards(no), JSON.stringify(no)).toBe(false);
    }
  });

  it('gives a card only to the two tools whose result carries an app link', () => {
    const card = { _meta: { ui: { resourceUri: 'ui://latelier/open-card.html', visibility: ['model'] } } };
    expect(cardMeta('propose_reference_rule')).toEqual(card);
    expect(cardMeta('show_query')).toEqual(card);
    expect(cardMeta('find_documents')).toBeUndefined();
  });

  it('serves the page with a border and no network allowance', () => {
    expect(cardContents()).toEqual({
      uri: CARD_URI,
      mimeType: CARD_MIME_TYPE,
      text: CARD_HTML,
      _meta: { ui: { prefersBorder: true } },
    });
    expect(CARD_HTML).toMatch(/^<!doctype html>/);
    // Self-contained: the host's default policy blocks every outside address.
    expect(CARD_HTML).not.toMatch(/https?:|src=|innerHTML/);
  });
});
