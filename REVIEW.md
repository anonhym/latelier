## Check the paths the change didn't touch

When a change adds a step that values or events must pass through (a serializer or codec, a guard on a lifecycle event, a new kind of owner or scope for a setting), look past the diff at what reaches the same place another way:
- values that are not plain objects (Buffer, Uint8Array, Date, class instances) going through code that only walks plain objects and arrays;
- other routes to the same action that skip the hooked event (an Electron API that quits or relaunches on its own, app.exit, another window);
- readers that take their context from whatever is focused or current, and so read the wrong Connection or collection once the new kind of item has no fixed one, or after the user switches tabs.
Raise a missed path as important when a real caller reaches it.
