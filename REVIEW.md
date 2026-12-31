## Check the paths the change didn't touch

When a change adds a step that values or events must pass through (a serializer or codec, a guard on a lifecycle event, a new kind of owner or scope for a setting), look past the diff at what reaches the same place another way:
- values that are not plain objects (Buffer, Uint8Array, Date, class instances) going through code that only walks plain objects and arrays;
- other routes to the same action that skip the hooked event (an Electron API that quits or relaunches on its own, app.exit, another window);
- readers that take their context from whatever is focused or current, and so read the wrong Connection or collection once the new kind of item has no fixed one, or after the user switches tabs.
Raise a missed path as important when a real caller reaches it.

## Look for the same defect next door

When a change fixes a bug, name the faulty pattern and search for it elsewhere: Find, Aggregation, scripts and shell, Agent tools, Import and Undo often do the same thing separately. Raise a sibling as important when a real caller reaches it, even if it predates the change.

## Check that options and errors survive the driver

When a change relies on a timeout, abort signal, read preference or error class, check that it takes effect on the exact call used. `Db.command` inherits nothing from the client, `getMore` drops a per-call socket timeout, and bulk writes wrap the original error. Ask for a test that fails when the option is removed.

## Follow a write to everything that shows it

For each write, check success, partial failure and a lost connection. A write that lost its connection may have landed, so never report or treat it as "nothing changed". In each case, check every open tab, the navigator, header counts, field suggestions and the Undo on offer.
