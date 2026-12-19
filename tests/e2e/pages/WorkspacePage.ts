import { expect, type Page } from '@playwright/test';
import { ConnectionSwitcherPage } from './ConnectionSwitcherPage';

/**
 * Workspace surface helpers. Locators target the stable anchors found in
 * Workspace.tsx, DbCollectionNavigator.tsx, QueryBar.tsx, BuilderPane.tsx,
 * and ResultArea.tsx.
 */
export class WorkspacePage {
  private readonly win: Page;

  /** The Connection Switcher layered over this Data View. */
  readonly switcher: ConnectionSwitcherPage;

  constructor(win: Page) {
    this.win = win;
    this.switcher = new ConnectionSwitcherPage(win);
  }

  // Tree navigator
  get navigator() { return this.win.locator('[aria-label="Database navigator"]'); }
  get navigatorTree() { return this.win.locator('[role="tree"][aria-label="Databases and collections"]'); }
  /** A Connection's root row in the navigator, by its id. */
  navigatorConnection(connectionId: string) {
    return this.win.locator(`[data-testid="nav-connection"][data-connection-id="${connectionId}"]`);
  }
  get navigatorFilter() { return this.win.locator('[aria-label="Database navigator"] input[aria-label="Filter collections"]'); }

  // Tab strip (uses role="tab" + aria-selected)
  get tablist() { return this.win.locator('[role="tablist"][aria-label="Collection view"]'); }

  /** The tab strip's `+ ▾` menu button. */
  get newTabMenu() { return this.win.getByRole('button', { name: 'New tab', exact: true }); }

  /** Opens a new Script tab from the tab strip's `+ ▾` menu. */
  async openNewScript() {
    await this.newTabMenu.click();
    await this.win.getByRole('menuitem', { name: 'New script', exact: true }).click();
  }

  /** Closes the tab strip's tab with this label (the label its × names). */
  async closeTab(label: string) {
    await this.win.getByRole('button', { name: `Close ${label}`, exact: true }).click();
  }

  /** Treeitem for a database — uses the data-testid baked into the navigator. */
  dbRow(dbName: string) {
    return this.win.locator(`[data-testid="nav-db-${dbName}"]`);
  }

  /**
   * The navigator's `Server` control on a Connection root (C05 §11.2): drawn on
   * hover or focus, so the root is hovered first. Opens the Connection's server tab.
   */
  async openServerFromNavigator(connectionName: string) {
    // An open Switcher popover covers the navigator's hover-revealed button.
    if (await this.switcher.listbox.isVisible()) {
      await this.switcher.trigger.click();
      await expect(this.switcher.listbox).toHaveCount(0);
    }
    await this.win.locator('[data-testid="nav-connection"]').filter({ hasText: connectionName }).hover();
    await this.win.getByRole('button', { name: `Server overview for ${connectionName}` }).click();
  }

  /**
   * The navigator's connection-level "Refresh" button — re-fetches the DB list.
   * Scoped to the navigator: Schema & indexes has a Refresh button of its own.
   */
  get navigatorRefreshButton() { return this.navigator.getByRole('button', { name: 'Refresh' }); }

  /** Treeitem for a collection inside a database. */
  collectionRow(dbName: string, collection: string) {
    return this.win.locator(`[data-testid="nav-coll-${dbName}-${collection}"]`);
  }

  /** The QueryBar textarea is the raw-filter input at the top of a collection tab. */
  get queryBarTextarea() { return this.win.locator('[data-testid="query-bar-input"]'); }

  /** The QueryBar Run button — top of the tab, always visible when a tab is open. */
  get queryBarRunButton() { return this.win.locator('[data-testid="query-run-btn"]'); }

  /**
   * The grid of every option, which replaces the pills on a tab with "Keep
   * options expanded" on. Only in the DOM then, so presence is the assertion
   * (W05 §9.2).
   */
  get queryBarAdvanced() { return this.win.locator('#query-bar-advanced'); }

  /** An option's pill in the Filter Bar row: `sort`, `project`, `limit`, or one promoted out of More. */
  optionPill(key: string) { return this.win.locator(`[data-testid="option-pill-${key}"]`); }

  /** The row's `⋯ More` menu: the unset options and "Keep options expanded". */
  get queryBarMore() { return this.win.locator('[data-testid="query-bar-more"]'); }

  /** Opens an option's editor from its pill, from More while it is unset there, or from the folded `Options` pill. */
  async openOption(key: string, nameInMore?: string) {
    // From the folded form on the pills are one `Options` pill, whose menu lists every option (W05 §10.3).
    const folded = this.win.locator('[data-testid="query-bar-options-folded"]');
    if ((await folded.count()) > 0) {
      await folded.click();
      const names: Record<string, string> = { sort: 'Sort', project: 'Project', limit: 'Limit' };
      const name = nameInMore ?? names[key];
      await this.win.getByRole('menuitem', { name: new RegExp(`^${name}`) }).first().click();
      return;
    }
    if (nameInMore !== undefined && (await this.optionPill(key).count()) === 0) {
      await this.queryBarMore.click();
      await this.win.getByRole('menuitem', { name: nameInMore, exact: true }).click();
      return;
    }
    await this.optionPill(key).click();
  }

  /** Turns this tab's "Keep options expanded" on or off from More. */
  async toggleOptionsExpanded() {
    // Folded, the same toggle is in the `Options` pill's menu (W05 §10.3).
    const folded = this.win.locator('[data-testid="query-bar-options-folded"]');
    await ((await folded.count()) > 0 ? folded : this.queryBarMore).click();
    await this.win.getByRole('menuitemcheckbox', { name: 'Keep options expanded' }).click();
  }

  /** Opens the Query Builder from the Filter Bar row when it is closed, which it is by default. */
  async openBuilder() {
    const toggle = this.win.locator('[data-testid="filter-bar-row"]').getByRole('button', { name: /^Builder \(/ });
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  }

  /** The Project pill: the Fields control's trigger, in the Filter Bar row. */
  get fieldsButton() { return this.optionPill('project'); }

  /** The projection text in the Fields control — only while the control is open. */
  get fieldsProjection() { return this.win.locator('[data-testid="fields-projection"]'); }

  /** Sort input: in the Sort pill's editor, or in the grid. */
  get queryBarSort() { return this.win.locator('[data-testid="query-bar-sort"]'); }

  /** Limit input: in the Limit pill's editor, or in the grid. */
  get queryBarLimit() { return this.win.locator('[data-testid="query-bar-limit"]'); }

  /** SKIP — read-only; driven by the pager (W15 §4.4). */
  get queryBarSkip() { return this.win.locator('[data-testid="query-bar-skip"]'); }

  /**
   * Table-level sort note in the header gutter — present only for a sort the
   * per-column arrows can't express (W15 §3.2).
   */
  get tableSortNote() { return this.win.locator('[data-testid="table-header-sort-note"]'); }

  /** Table header cell for a column. */
  tableHeader(field: string) {
    return this.win.locator(`[data-testid="table-header-${field}"]`);
  }

  /** The QueryBar "Run options" chevron — opens the Run/Explain menu. */
  get queryBarRunOptionsButton() { return this.win.locator('[data-testid="query-run-options-btn"]'); }

  /** The canvas header's `⋯` menu trigger — hosts bulk and data actions. */
  get resultOverflowMenuButton() { return this.win.getByRole('button', { name: 'More actions', exact: true }); }

  /** "Delete matching…" item inside the canvas header's `⋯` menu. */
  get deleteAllMatchingMenuItem() {
    return this.win.getByRole('menuitem', { name: /Delete matching/ });
  }

  /** "Update matching…" item inside the canvas header's `⋯` menu. */
  get updateAllMatchingMenuItem() {
    return this.win.getByRole('menuitem', { name: /Update matching/ });
  }

  // T0.4 — contextual bulk-action bar, visible once ≥1 result row is selected.
  get selectionBarCount() { return this.win.locator('[data-testid="selection-bar-count"]'); }
  get selectionBarCopyButton() { return this.win.locator('[data-testid="selection-bar-copy"]'); }
  get selectionBarDeleteButton() { return this.win.locator('[data-testid="selection-bar-delete"]'); }
  get selectionBarClearButton() { return this.win.locator('[data-testid="selection-bar-clear"]'); }

  // Result-view switch is a Mantine SegmentedControl (role="radiogroup"). Each
  // option renders a visible <label>, while its radio <input> is sr-only
  // (height/width: 0) — so target the labels, not a button/radio role.
  private get viewSwitch() { return this.win.getByRole('radiogroup'); }
  get viewTreeButton() { return this.viewSwitch.getByText('Tree', { exact: true }); }
  get viewJsonButton() { return this.viewSwitch.getByText('JSON', { exact: true }); }
  get viewTableButton() { return this.viewSwitch.getByText('Table', { exact: true }); }

  /** A tab in the top-level tab strip. Tabs render the collection name as visible text. */
  tabByName(name: string) {
    return this.win.locator(`[role="tab"]`).filter({ hasText: name });
  }

  async waitNavigatorVisible() {
    await expect(this.navigator).toBeVisible({ timeout: 10000 });
  }

  /**
   * Waits for a DB row to appear, clicking Refresh every second in the
   * meantime.
   *
   * Why this exists: a database created moments earlier via `doc.insert` can
   * be genuinely absent from the very next `listDatabases` the navigator
   * issues — reproduced directly against a real `mongodb-memory-server`, the
   * identical query returns `[]` immediately after the write and `['shop']`
   * a beat later. `DbCollectionNavigator`'s own fetch only runs once per
   * connection (gated on `dbsPresent`), so a first empty answer sticks
   * without a nudge; its own "Refresh" button re-fetches unconditionally.
   */
  async waitForDb(dbName: string, timeout = 8000) {
    const row = this.dbRow(dbName);
    const deadline = Date.now() + timeout;
    for (;;) {
      // Each wait returns the moment the row appears, rather than sleeping a
      // fixed interval regardless of how fast it actually shows up.
      const appeared = await expect(row)
        .toBeVisible({ timeout: 1000 })
        .then(() => true)
        .catch(() => false);
      if (appeared) return;
      if (Date.now() > deadline) break;
      await this.navigatorRefreshButton.click().catch(() => {});
    }
    await expect(row).toBeVisible({ timeout: 1000 });
  }

  /**
   * Click a DB row, and return once its collection list has stopped reloading.
   * An expand re-fetches a list the navigator already holds (cached earlier,
   * possibly before a later seed landed), and the rows shift when the answer
   * arrives. A click aimed at a row before then can land on its neighbour.
   * The spinner is raised synchronously by the click, so "gone" means settled.
   */
  async toggleDb(dbName: string) {
    await this.dbRow(dbName).click();
    await expect(this.win.locator(`[data-testid="nav-db-spinner-${dbName}"]`)).toHaveCount(0, {
      timeout: 10_000,
    });
  }

  /**
   * Opens a Connection's navigator root if it is closed. Choosing a Connection
   * in the Switcher reveals its root (W01 §16.5), and the roots are an
   * accordion, so a spec that seeded two Connections and means to browse the
   * first calls this before reaching for a database both list.
   */
  async expandNavigatorRoot(connectionName: string) {
    const root = this.win.getByRole('treeitem', { name: new RegExp(`^${connectionName}\\.`) });
    if ((await root.getAttribute('aria-expanded')) !== 'true') await root.click();
    await expect(root).toHaveAttribute('aria-expanded', 'true');
  }

  /** Click a DB row, then a collection row, and wait for its tab to be active. */
  async openCollectionFromNavigator(dbName: string, collection: string) {
    await this.waitForDb(dbName);
    // Expand the DB if not already; clicking the row toggles expansion.
    await this.toggleDb(dbName);
    await expect(this.collectionRow(dbName, collection)).toBeVisible({ timeout: 5000 });
    // A double-click keeps the tab: a single click opens the preview tab,
    // which the next single click on another collection replaces, and specs
    // that open two collections expect both to stay.
    await this.collectionRow(dbName, collection).dblclick();
    // The navigator row's own selection follows the focused tab's database
    // and collection. A tab-name check can't tell same-named collections in
    // two databases apart: with one already open it either matches both
    // tabs, or passes against the old one before the new tab (created after
    // an async IPC round-trip) exists.
    await expect(this.collectionRow(dbName, collection)).toHaveAttribute('aria-selected', 'true', {
      timeout: 5000,
    });
  }
}
