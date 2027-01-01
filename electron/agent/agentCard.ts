/**
 * The "Open in L'Atelier" card (X32 §7.1): an MCP App (`io.modelcontextprotocol/ui`)
 * a host may draw beside the text result of the tools that file something for
 * the user. The text result never changes, so a host without cards loses
 * nothing. The card only navigates: its one action asks the host to open the
 * `latelier://` link the text already carries.
 */

const UI_EXTENSION = 'io.modelcontextprotocol/ui';
export const CARD_MIME_TYPE = 'text/html;profile=mcp-app';
export const CARD_URI = 'ui://latelier/open-card.html';

/** The tools whose text result ends with an app link. */
const CARD_TOOLS: ReadonlySet<string> = new Set(['propose_reference_rule', 'show_query']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether these client capabilities say the host draws MCP App cards. */
export function acceptsCards(capabilities: unknown): boolean {
  if (!isRecord(capabilities) || !isRecord(capabilities.extensions)) return false;
  const ui = capabilities.extensions[UI_EXTENSION];
  return isRecord(ui) && Array.isArray(ui.mimeTypes) && ui.mimeTypes.includes(CARD_MIME_TYPE);
}

/** The `_meta` that gives a `tools/list` entry its card, or nothing for a tool without one. */
export function cardMeta(toolName: string): { _meta: { ui: { resourceUri: string; visibility: string[] } } } | undefined {
  // `model` only: neither tool is for the card to call.
  return CARD_TOOLS.has(toolName) ? { _meta: { ui: { resourceUri: CARD_URI, visibility: ['model'] } } } : undefined;
}

/** What `resources/read` answers for the card. With no `csp` the host's default applies: no network at all. */
export function cardContents(): { uri: string; mimeType: string; text: string; _meta: { ui: { prefersBorder: boolean } } } {
  return { uri: CARD_URI, mimeType: CARD_MIME_TYPE, text: CARD_HTML, _meta: { ui: { prefersBorder: true } } };
}

/**
 * One self-contained page. Names come from the Agent's own arguments, so they
 * are only ever set as text. The link is taken from the result by its exact
 * shape (an app-owned kind and a UUID), never from the arguments.
 */
export const CARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Open in L'Atelier</title>
<style>
:root { color-scheme: light; --ink: #1a1a2e; --muted: #5b5b6c; --bg: #ffffff; --fill: #6552e0; }
:root[data-theme="dark"] { color-scheme: dark; --ink: #cdd5de; --muted: #9aa5b1; --bg: #161a1e; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 13px/1.45 Inter, system-ui, sans-serif; }
main { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 12px 14px; }
.text { flex: 1 1 220px; min-width: 0; }
h1 { margin: 0; font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
p { margin: 2px 0 0; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
button { height: 32px; padding: 0 14px; border: 0; border-radius: 6px; background: var(--fill); color: #ffffff; font: inherit; font-weight: 600; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
code { user-select: all; }
[hidden] { display: none; }
</style>
</head>
<body>
<main>
<div class="text"><h1 id="title">L'Atelier</h1><p id="note" role="status">Waiting for the result</p><p id="fallback" hidden>Your app did not open it. Copy this link into a browser: <code id="link"></code></p></div>
<button id="open" type="button" hidden>Open in L'Atelier</button>
</main>
<script>
(function () {
  var LINK = /latelier:\\/\\/(?:proposal|session)\\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
  var nextId = 1, waiting = {}, link = null;
  var $ = function (id) { return document.getElementById(id); };
  function post(message) { message.jsonrpc = '2.0'; window.parent.postMessage(message, '*'); }
  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      waiting[id] = { resolve: resolve, reject: reject };
      post({ id: id, method: method, params: params });
    });
  }
  function theme(context) {
    if (context && context.theme) document.documentElement.setAttribute('data-theme', context.theme === 'dark' ? 'dark' : 'light');
  }
  function name(value) { return typeof value === 'string' ? value : ''; }
  function onInput(args) {
    if (!args) return;
    if (args.sourceCollection) {
      $('title').textContent = name(args.sourceCollection) + '.' + name(args.sourceField) + ' \\u2192 ' + name(args.targetCollection) + '.' + (name(args.targetField) || '_id');
    } else if (args.collection) {
      $('title').textContent = (args.kind === 'aggregate' ? 'Aggregation on ' : 'Query on ') + name(args.database) + '.' + name(args.collection);
    }
  }
  function onResult(result) {
    var text = (result.content || []).map(function (part) { return part.type === 'text' ? part.text : ''; }).join('\\n');
    // The last one: the app writes its link after any name the Agent chose.
    var found = result.isError ? null : text.match(LINK);
    link = found ? found[found.length - 1] : null;
    $('open').hidden = link === null;
    $('note').textContent = link === null
      ? 'Nothing to open. The answer above says why.'
      : link.indexOf('proposal') > 0 ? 'Proposed. Nothing changes until you accept it.' : 'Ready to look at. It has not run.';
  }
  $('open').addEventListener('click', function () {
    if (link === null) return;
    $('fallback').hidden = true;
    request('ui/open-link', { url: link }).then(function (answer) {
      if (answer && answer.isError) throw new Error('refused');
    }).catch(function (error) {
      // The user's own No in the host's question is an answer, not a failure.
      if (/denied|cancel/i.test(String(error && error.message))) return;
      $('link').textContent = link;
      $('fallback').hidden = false;
    });
  });
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || message.jsonrpc !== '2.0') return;
    if (message.method === undefined) {
      var pending = waiting[message.id];
      if (!pending) return;
      delete waiting[message.id];
      if (message.error) pending.reject(new Error(message.error.message)); else pending.resolve(message.result);
    } else if (message.method === 'ui/notifications/tool-input') onInput(message.params && message.params.arguments);
    else if (message.method === 'ui/notifications/tool-result') onResult(message.params || {});
    else if (message.method === 'ui/notifications/tool-cancelled') $('note').textContent = 'Cancelled.';
    else if (message.method === 'ui/notifications/host-context-changed') theme(message.params);
    else if (message.id !== undefined) {
      if (message.method === 'ui/resource-teardown' || message.method === 'ping') post({ id: message.id, result: {} });
      else post({ id: message.id, error: { code: -32601, message: 'Method not found' } });
    }
  });
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'latelier-card', version: '1' },
    clientInfo: { name: 'latelier-card', version: '1' },
    appCapabilities: {}
  }).then(function (host) {
    theme(host && host.hostContext);
    post({ method: 'ui/notifications/initialized', params: {} });
    new ResizeObserver(function () {
      var box = document.querySelector('main').getBoundingClientRect();
      post({ method: 'ui/notifications/size-changed', params: { width: Math.ceil(box.width), height: Math.ceil(box.height) } });
    }).observe(document.querySelector('main'));
  });
})();
</script>
</body>
</html>
`;
