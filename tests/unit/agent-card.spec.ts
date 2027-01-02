import { describe, expect, it, vi } from 'vitest';
import { acceptsCards, cardContents, cardMeta, CARD_HTML, CARD_MIME_TYPE, CARD_URI, openInLatelierInputSchema, runOpenInLatelier } from '../../electron/agent/agentCard';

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

  it("keeps the card's own tool from the model", () => {
    expect(cardMeta('open_in_latelier')).toEqual({ _meta: { ui: { visibility: ['app'] } } });
    expect(CARD_HTML).toContain("name: 'open_in_latelier'");
  });

  it('follows a Proposal or session link, once its row is written', () => {
    const id = '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';
    for (const link of [`latelier://proposal/${id}`, `latelier://session/${id}`]) {
      const openLink = vi.fn();
      const outcome = runOpenInLatelier({ link }, { openLink });
      expect(outcome).toMatchObject({ text: "Shown in L'Atelier.", count: 0 });
      expect(openLink).not.toHaveBeenCalled();
      outcome.afterCommit!();
      expect(openLink.mock.calls).toEqual([[link]]);
    }
  });

  it('refuses any other link', () => {
    const id = '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';
    for (const link of [`latelier://connection/${id}`, `latelier://call/${id}`, `latelier://collection/${id}/shop/orders`, 'https://example.com', '']) {
      const openLink = vi.fn();
      expect(() => runOpenInLatelier({ link }, { openLink }), link).toThrow(
        'link: is not a Proposal or session link. The link from the tool result is accepted',
      );
      expect(openLink).not.toHaveBeenCalled();
    }
  });

  it('takes a link and nothing else', () => {
    expect(openInLatelierInputSchema.safeParse({ link: 'x'.repeat(200) }).success).toBe(true);
    for (const no of [{}, { link: 1 }, { link: 'x'.repeat(201) }, { link: 'x', host: {} }]) expect(openInLatelierInputSchema.safeParse(no).success).toBe(false);
    expect(openInLatelierInputSchema.shape.link.meta()?.description).toBe('The Proposal or session link the card was given.');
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
