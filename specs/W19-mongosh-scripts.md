# W19 — Scripts written the mongosh way, with editor help

> **Status: Implemented.** All four slices of §7. It amends [W12](./W12-script-editor.md) (§3 "Behaviour of the script itself", §4.2 completions).

## Purpose

A script tab looks like mongosh but follows the Node.js driver's rules. A script pasted from a tutorial, from Compass or from mongosh can fail, or worse, run and give a wrong answer:

- `const u = db.users.findOne(); u.name` gives `undefined`, because `findOne()` returned a promise nobody awaited.
- `db.users.find({}, { name: 1 })` returns whole documents, because the driver reads the second argument as options.
- `db.users.getIndexes()` is "not a function".

This spec makes the Script tab follow mongosh, then teaches the editor to help with what a script can really call: completion, error markers, parameter hints and hover help.

"Dialect" is not used here for the way scripts are written: `CONTEXT.md` reserves it for the SQL Engines.

## Scope

- **In**: implicit await in scripts; `find`/`findOne` taking a projection second; the mongosh names in §3; completion by context; error markers; parameter hints; hover help.
- **In**: the shell pane (W11) gets §2 and §3, because both panes share one `db` facade.
- **Out**: implicit await in the shell pane. It already settles a promise typed on its own line. A line such as `db.users.findOne().name` still needs `await` there.
- **Out**: types on variables and results (completing `u.` after `const u = db.users.findOne()`). It needs the TypeScript language service, and is its own decision.
- **Out**: `watch`, the bulk builders, `mapReduce`, `rs`, `sh`, `load`, `require`, and the old `insert`, `update`, `remove`, `save`. The editor names the replacement where there is one (§5).
- **Out**: the shell's bare commands in a script (`use shop`, `show dbs`). They are not JavaScript. `use("shop")` works.
- **Out**: saved scripts, which are [W20](./W20-saved-scripts.md), and running only the selected text.

## Dependencies

- [W12](./W12-script-editor.md): the runner, the bridge, the tab. [W11](./W11-mongo-shell.md): shares the facade.
- [X02](./X02-field-suggestions.md), [X03](./X03-mql-operators.md), [X04](./X04-operator-docs.md): sampled fields, the operator catalog with its contexts, and its docs.
- [ADR 0005](../docs/adr/0005-read-only-connection-enforcement.md) and [ADR 0014](../docs/adr/0014-out-of-process-script-runner.md): the read-only guard and the process split. Both stand; §3.2 widens the read allowlist by two names.
- New packages: `@mongosh/async-rewriter2` (Apache-2.0, brings Babel; runner only) and `@codemirror/lint` (renderer; already installed through CodeMirror's own packages).

## 1. Implicit await

### 1.1 What the user sees

A database call gives its value, not a promise, wherever it appears: in an expression, a helper function, an `if`, an `Array.map` or `filter` callback, a cursor's `map` or `forEach` callback, or a `for…of` over a cursor. `await` at the top level of a script is a syntax error, as in mongosh and in Studio 3T, which runs mongosh by default. It stays valid inside an `async` function.

The rule is to match mongosh rather than accept more than it does: a script that runs here should also run there, and the user has one set of rules to know.

### 1.2 How

MongoDB's own rewriter, the one mongosh uses, transforms the source so that each expression is awaited at run time **if** its value carries a marker symbol.

1. The source goes to the rewriter as the user wrote it. The rewriter returns the script's last value itself, so `wrapSource` and the line offset in `scriptSource.ts` are removed. Before that, `acorn` parses the source with top-level `await` and `return` allowed, only to find them and refuse them with the fix (§1.3). It also catches `await (x)`, which a plain parse reads as a call to a function named `await`.
2. A script's value is therefore what mongosh gives: the last expression evaluated, including one inside an `if` or a loop. A declaration adds none, so `const x = 5;` alone has no value and `7; const x = 5;` gives 7.
3. The rewriter's runtime support code is evaluated in the script's context before the script. It replaces array methods such as `map` and `filter` in that context with versions that can wait for a callback. An array made outside that context (one in a result, or from `EJSON.parse` and `EJSON.deserialize`) is given the context's array prototype before the script sees it, at every depth: with the built-in methods, a `filter` whose callback calls the database would keep every item.
4. The facade marks each promise it hands out with `Symbol.for('@@mongosh.syntheticPromise')`, and a cursor with `Symbol.for('@@mongosh.syntheticAsyncIterable')`. This covers collection, `db`, admin and cursor calls that reach the server, `forEach`, and `sleep`. A promise the script made itself is never marked, so it behaves as in plain JavaScript.

The rewrite runs in the **runner child**, never in main: parsing a hostile or huge source must not be able to stall the app, and the wall-clock kill has to cover it.

### 1.3 What changes for scripts that already exist

| Written today | After |
| --- | --- |
| `await db.c.findOne()` at the top level | **fails**: a syntax error. Remove `await` |
| `for await (… of db.c.find())` at the top level | **fails**: a syntax error. Write `for (… of db.c.find())` |
| `return` at the top level | **fails**: a syntax error. End the script with the value |
| `await Promise.all([db.a.findOne(), db.b.findOne()])` | **fails** at the top level. Write `[db.a.findOne(), db.b.findOne()]`; the calls run one after the other |
| any of these inside an `async` function | works |
| `db.c.findOne().then(…)`, also `.catch(…)` and `.finally(…)` | **fails**: `then is not a function`, since the call already gave its value |
| a database call in a class constructor or a `sort` comparator | fails with the rewriter's `ASYNC-10012` error; before, it silently used a promise |
| any error thrown inside a non-async generator, a database call included | fails, but the rewriter loses the message (mongosh has the same defect); the run says so |

A script that used a call's value needed `await` until now, so most scripts longer than one query need this edit. What makes that acceptable is that they fail **before anything runs**, on a parse error, never halfway through and never with a wrong answer. The messages carry the fix:

- top-level `await`: `database calls already wait here: remove "await" (line 3)`;
- `for await` and `return` at the top level: the form to write instead;
- `.then`, `.catch`, `.finally` on a database call: `use the value directly, or try/catch`. This one is a runtime error, so calls before it have run. The editor marks it beforehand (§5).

There is no compatibility mode, and scripts are not edited automatically.

`await db.dropCollection('x').catch(() => null)`, meaning "drop it if it exists", becomes `try { db.dropCollection('x') } catch {}`.

### 1.4 Error positions

- A **syntax error** keeps its line. The rewriter reports a position in the user's own source.
- A **runtime error** loses its line in the stack, because the rewritten code has different lines. The tab shows only the error's code and message, so nothing visible is lost, and the message still quotes the user's own code (`db.things.fnd is not a function`).

### 1.5 Cost

Measured with the built runner under Node, medians, including starting the process: an empty run takes 114 ms (it was about 70), a 300-line script about 340 ms (about 75), and a script with a loop of a million additions about 370 ms (about 73), since every expression in it is checked. The shell loads the same file, so opening it costs the same extra 45 ms or so. Not measured in the packaged app.

The rewriter and Babel stay outside the runner's bundle and load from `node_modules`, like `bson`. They add about 17 MB on disk before packing.

## 2. `find` and `findOne`: projection second

`find(filter, projection, options)` and `findOne(filter, projection, options)`, as in mongosh. The facade turns this into the driver's `find(filter, { ...options, projection })`, so the frame, main and the read-only check do not change.

Scripts written as `find(filter, options)` would now be read as a projection. That must not happen silently: `find({}, { limit: 20 })` would return everything. When there is no third argument and **every** key of the second is a driver `find` option name (`projection`, `sort`, `limit`, `skip`, `hint`, `collation`, `maxTimeMS`, …):

- if any value cannot be a plain include or exclude (it is not `0`, `1`, `true` or `false`), the call is **refused** before it reaches the server: `find's second argument is the projection. Pass options third: find(filter, {}, { limit: … })`;
- otherwise (`{ limit: 1 }` could be a field called `limit`), it runs as a projection and prints one notice per run saying so.

A real projection the refusal catches by mistake, such as a sub-field of a field named `sort`, can be written with a dotted path or `.projection()`.

## 3. mongosh names

### 3.1 Added

| Name | Becomes |
| --- | --- |
| `db.c.getIndexes()` | `indexes()` |
| `db.getCollectionNames()` | the names from `listCollections`, sorted |
| `db.getCollectionInfos(filter?)` | `listCollections(filter).toArray()` |
| `db.adminCommand(cmd)` | `db.admin().command(cmd)` |
| `cursor.projection(p)` | `project(p)` |
| `cursor.pretty()` | returns the cursor; output is already formatted |
| `cursor.itcount()` | iterates and counts, in the runner |
| `cursor.size()` | `count()` |
| `sleep(ms)` | waits; bounded by the run's timeout |

All are written in the facade over calls that already exist. `rpcSurface.ts` does not grow, so nothing new is callable in main.

A collection that has one of the new `db` names is reached with `db.getCollection("adminCommand")`, as for `db.stats` today.

### 3.2 On a Read-Only Connection

`indexes` and `listIndexes` join `READ_COLL_METHODS`. Both only read, and today `getIndexes()` would be refused as if it were a write. Methods on `db` itself stay refused, so `getCollectionNames`, `getCollectionInfos` and `adminCommand` are refused there, as `listCollections` and `runCommand` are.

## 4. Completion

One catalog, `src/components/scriptEditor/scriptSurface.ts`, lists every collection, cursor, `db` and admin method and every global a script can use, each with its signature, a one-line summary, and what it returns (a value, a cursor, a collection or a `db`). It replaces the two lists in `mongoCompletions.ts`. The renderer cannot import from `electron/`, so a unit test compares the catalog with `rpcSurface.ts` plus the facade's own names, in both directions: nothing offered that would be refused, nothing callable left out.

- **`watch`, `stats` and `mapReduce` are no longer offered** on a collection. The runner refuses them.
- **Cursor methods** are offered after a call that returns a cursor, through a chain (`db.c.find().sort({…}).`), including one split over several lines.
- **`db.getCollection("c").`** and **`db.getSiblingDB("d").c.`** complete like `db.c.`.
- **Operators follow their position.** The editor works out the context and ranks with the catalog's `OperatorContext`, as the stage editor does: query operators in a filter, update operators at the top of an update, stages at the top of a pipeline stage, expressions and accumulators inside one. An operator from another context ranks lower instead of disappearing.
- Inside a stage of an `aggregate([...])` literal, the script editor uses the stage editor's grammar (`aggGrammar.ts`), so the two agree.
- Fields are offered in the projection argument, in `sort`, `projection` and `hint`, and in documents being inserted, besides the places they are offered today.
- Option names are offered in an options argument.

- Beside `$each` in `$push` and `$addToSet`, its modifiers are offered.
- A collection whose name cannot follow a dot (`my-logs`), or that a `db` method hides (`stats`), is completed as `getCollection("…")`.

`caretContext.ts` decides what the caret is in, from the syntax tree. A filter, a projection and a pipeline stage are then handed to the stage editor's own completion source, which is why the two agree. In an inserted document, and below `$set`, each level offers its own names, since a dotted path is not allowed there.

Completion never runs a query of its own. It uses the schema sample the app already takes and caches, and offers no value from the collection's validator, which would need a read. The collections of another database (`db.getSiblingDB("d").`) are not known, so only the methods are offered there.

## 5. Error markers

`@codemirror/lint` underlines a problem, marks its line in the gutter and gives the message on hover. The check is a pure function over the source. It runs after a pause in typing, and never blocks Run.

| Problem | Severity |
| --- | --- |
| A syntax error, with the parser's message | error |
| `await`, `for await` or `return` at the top level, with the fix from §1.3 | error |
| `use shop`, `show dbs`: says to write `use("shop")` or `db.getCollectionNames()` | error |
| An unknown method on a collection, a cursor, `db` or `db.admin()`, with the closest known name | error |
| A method L'Atelier does not support (`watch`, the bulk builders, `mapReduce`) | error |
| `insert`, `update`, `remove`, `save`: names the replacement | error |
| `.then`, `.catch` or `.finally` directly on a database call (§1.3) | error |
| `find(filter, options)` in the shape §2 refuses | error |
| A `$operator` in a filter, update or pipeline literal that is a typo of a real one, with that name | warning |

It only reports what it can see for sure: a chain starting at `db` whose methods are written out. `db[name]`, a collection held in a variable and an operator in a built-up object are left alone. A false error teaches the user to ignore all of them, so when in doubt it says nothing. That is also why:

- an unknown operator with no real name close to it is not reported: it may be newer than the app's catalog;
- in an update document only the top level is read, since below it are the values to store;
- a script that rebinds `db` to something else gets no method marker at all;
- when the source does not parse, the syntax error is the only marker.

The parser is `acorn`, with top-level `await` and `return` allowed, so that each use is found and gets its own message. `scriptTopLevel.ts` holds that search and `findOptionNames.ts` the rule of §2, and the runner uses both: what the editor marks is what a run refuses.

Stage bodies, the Document Editor and the view dialog share `ScriptEditor` but hold an object, not a script. Markers, hints and hover are on for the Script tab only.

## 6. Parameter hints and hover help

- **Parameter hints.** Typing `(` or `,` in a known call shows its signature with the current argument in bold: `updateOne(filter, update, options)`. It closes on `)`, on Escape, or when the caret leaves the call. ⌘⇧Space (Ctrl+Shift+Space) opens it by hand.
  A call that takes nothing shows no hint. A global (`ObjectId(`) has one too.
- **Hover.** A known method or global shows its signature and summary. An operator shows the docs X04 already holds, in the same panel, for the meaning it has at that place (`$set` in an update is not the `$set` stage).
- Escape closes a completion list first, then the hint, then does what it does today. Inside a dialog neither may close the dialog.
- Hints and hover text are readable by a screen reader, and hover is never the only way to a message: `F8` steps through the markers and Shift-F8 goes back; each shows and announces its message.

## 7. Slices

Each is shippable alone, in this order. Later ones describe what earlier ones make true.

1. **Runner**: implicit await, projection second, the added names, the read-only change. W12 and the shell's `help` text are updated here.
2. **Completion** by context, with the catalog and its parity test.
3. **Error markers.**
4. **Parameter hints and hover.**

Until slice 3 ships, a leftover `await` or `.then` is only explained when the user runs the script. The release that carries slice 1 says in its notes that scripts no longer use `await`.

## 8. Acceptance criteria

- `const u = db.users.findOne(); u.name` returns the name, with no `await`.
- Top-level `await`, `for await` and `return` are refused before anything runs, with the message of §1.3 and the right line. A write on the line above such an `await` does not happen.
- `await` inside an `async` function works, and `for (const d of db.c.find())` iterates the documents.
- A database call inside a helper function and inside a `map` callback gives its value.
- `try { db.c.insertOne(dup) } catch (e) { … }` catches a duplicate-key error with no `await`.
- `db.c.findOne().then(f)` fails with a message that says to use the value directly.
- `db.c.find({}, { name: 1 })` returns only `_id` and `name`.
- `db.c.find({}, { limit: 20 })` is refused, names the right form, and sends nothing to the server.
- `db.c.find({}, { limit: 1 })` runs as a projection and prints one notice.
- Every name in §3.1 works. On a Read-Only Connection `getIndexes()` works and every write is still refused by every route W12 lists.
- A syntax error names the user's line.
- An empty run is at most 100 ms slower than before, measured and recorded (§1.5).
- After `db.c.find().` the list holds cursor methods and no collection method. `watch`, `stats` and `mapReduce` are not offered on a collection.
- `$set` ranks above `$match` in an update, and `$match` above `$inc` at the top of a pipeline stage (`$set` is a stage as well).
- Each row of §5 is marked, Run still works with a marker present, and the scripts in W12's tests, once rewritten without `await`, get no error marker unless they are meant to fail.
- `updateOne(` shows the hint, and the bold argument follows the caret.
- The runner still ships in the packaged app with no `mongodb` in its bundle.

## 9. Test cases

- **Unit**: the rewriter over each script shape in §1.3; the projection rule (each option name, mixed keys, a third argument, plain flag values); the catalog parity test; the operator context at a caret for filter, update, pipeline and nested positions; the marker check, one hit and one near miss per row of §5, and linear time on a long adversarial source; the argument index for hints with nested calls, strings and template literals. The projection rule, the context detection, the marker check and the argument index go in Stryker's `mutate` list.
- **Integration** (`script-service`, `script-rpc`, `shell-runner`, real server): the runner criteria of §8, the read-only routes again, a crafted frame gaining nothing from the new names, a kill during the rewrite of a very large source, and the facade's new names in the shell.
- **Component** (`script-help`): markers appear and clear, a run goes ahead with one, `F8`, the hint's content and the Escape order. An editor without `scriptHelp`, as the stage editor and the Document Editor are, shows none of them.
- **E2E** (`x03-script-editor-ui`): a pasted mongosh script with no `await` and a projection shows the right table; a misspelled method is marked before the run; the hint follows the argument; hover shows a method's and an operator's help (jsdom has no layout to hover over).
