import { javascriptLanguage } from '@codemirror/lang-javascript';
import type { SyntaxNode, Tree } from '@lezer/common';
import { OPERATORS } from '../../features/fieldSuggestions/operators';
import { FIND_OPTION_NAMES, misplacedOptionsText } from '../../utils/findOptionNames';
import { nearestName } from '../../utils/nearestName';
import { syntaxErrorOf, TOP_LEVEL_HINT, topLevelUses } from '../../utils/scriptTopLevel';
import { keyOf, resolveCall, resolveChain, type ReadText, type ResolvedCall } from './callChain';
import { NOT_HERE, SURFACE, type SurfaceType } from './scriptSurface';

/** A problem in a script that can be seen without running it (W19 §5). */
export interface ScriptProblem {
  from: number;
  to: number;
  severity: 'error' | 'warning';
  message: string;
}

/**
 * Every problem that is certain. A false one teaches the user to ignore the
 * rest, so what only a run can tell (a computed name, a collection held in a
 * variable, an object built up elsewhere) is left alone.
 */
export function checkScript(source: string): ScriptProblem[] {
  const uses = topLevelUses(source);
  // The tree of a source that does not parse is a guess, so nothing else is read from it.
  if (uses === null) return syntaxProblem(source);
  const problems = uses.map((use): ScriptProblem => ({
    from: use.from,
    to: use.to,
    severity: 'error',
    message: TOP_LEVEL_HINT[use.kind],
  }));
  problems.push(...callProblems(source, javascriptLanguage.parser.parse(source)));
  return problems.sort((a, b) => a.from - b.from);
}

/** Matched against a trimmed line: with the space around it in the pattern too, a long run of spaces takes quadratic time. */
const SHELL_WORDS = /^(use|show)[ \t]+["']?([\w-]+)["']?[ \t]*;?$/;

function syntaxProblem(source: string): ScriptProblem[] {
  const error = syntaxErrorOf(source);
  if (error === null) return [];
  const lineStart = source.lastIndexOf('\n', error.pos - 1) + 1;
  const lineEnd = source.indexOf('\n', error.pos);
  const line = source.slice(lineStart, lineEnd === -1 ? source.length : lineEnd);
  const shell = SHELL_WORDS.exec(line.trim());
  if (shell !== null) {
    const from = lineStart + line.indexOf(shell[1]!);
    return [{ from, to: lineStart + line.trimEnd().length, severity: 'error', message: shellText(shell[1]!, shell[2]!) }];
  }
  // At the end of the source there is nothing left to underline but the last character.
  const from = Math.min(error.pos, Math.max(0, source.length - 1));
  return [{ from, to: Math.min(from + 1, source.length), severity: 'error', message: error.message }];
}

function shellText(word: string, name: string): string {
  if (word === 'use') return `"use" is a function in a script: write use("${name}")`;
  const instead =
    name === 'dbs' || name === 'databases' ? 'db.admin().listDatabases()' : 'db.getCollectionNames()';
  return `"show" only works at the mongosh prompt: write ${instead}`;
}

function callProblems(source: string, tree: Tree): ScriptProblem[] {
  const read: ReadText = (from, to) => source.slice(from, to);
  if (rebindsDb(tree, read)) return [];
  const problems: ScriptProblem[] = [];
  tree.iterate({
    enter: ({ name, node }) => {
      if (name !== 'CallExpression') return;
      const call = resolveCall(node, read);
      if (call === null) return;
      if (call.entry !== undefined) problems.push(...argumentProblems(call, node, read));
      // `db.c.name?.()` asks whether it is there.
      else if (node.getChild('?.') === null) problems.push(...unknownMethod(call));
    },
  });
  return problems;
}

/** Whether some `db` in the script may be something else than the script's own. */
function rebindsDb(tree: Tree, read: ReadText): boolean {
  let rebound = false;
  tree.iterate({
    enter: ({ name, from, to, node }) => {
      if (name === 'VariableDefinition' && read(from, to) === 'db') rebound = true;
      // `{ db }` in a pattern, with or without a default.
      if (name === 'PatternProperty' && /^db\b(?!\s*:)/.test(read(from, to))) rebound = true;
      if (name !== 'AssignmentExpression') return;
      const target = node.firstChild!;
      if (read(target.from, target.to) !== 'db') return;
      // `db = db.getSiblingDB("shop")` is still a database.
      if (resolveChain(node.lastChild!, read)?.type !== 'db') rebound = true;
    },
  });
  return rebound;
}

const PROMISE_METHODS: ReadonlySet<string> = new Set(['then', 'catch', 'finally']);
const OWNER: Readonly<Record<SurfaceType, string>> = {
  db: 'db',
  admin: 'db.admin()',
  collection: 'a collection',
  cursor: 'a cursor',
  value: 'a value',
};

function unknownMethod({ on, name, nameNode }: ResolvedCall): ScriptProblem[] {
  const at = { from: nameNode.from, to: nameNode.to, severity: 'error' as const };
  if (PROMISE_METHODS.has(name)) {
    const instead =
      on.type === 'cursor'
        ? 'read the cursor with .toArray(), and use try/catch for errors'
        : 'use the value directly, or try/catch';
    return [{ ...at, message: `.${name}() is not available: a database call already gives its value. Instead, ${instead}` }];
  }
  // What a value has depends on the data; a database and a cursor also have every object's own methods.
  if (on.type === 'value' || (on.type !== 'collection' && name in Object.prototype)) return [];
  const missing = `${OWNER[on.type]} has no method "${name}"`;
  const instead = on.type === 'collection' ? NOT_HERE.get(name) : undefined;
  if (instead !== undefined) return [{ ...at, message: `${missing}: ${instead}` }];
  const nearest = nearestName(name, SURFACE[on.type].map((entry) => entry.name));
  return [{ ...at, message: nearest === null ? missing : `${missing}. Did you mean ${nearest}?` }];
}

const NOT_ARGUMENTS: ReadonlySet<string> = new Set(['(', ')', ',', 'LineComment', 'BlockComment']);

function argumentProblems({ on, name, entry }: ResolvedCall, node: SyntaxNode, read: ReadText): ScriptProblem[] {
  const problems: ScriptProblem[] = [];
  const args: SyntaxNode[] = [];
  for (let child = node.getChild('ArgList')?.firstChild ?? null; child !== null; child = child.nextSibling) {
    // After a spread, nothing says which argument is which.
    if (child.name === 'Spread') return [];
    if (!NOT_ARGUMENTS.has(child.name)) args.push(child);
  }
  if (on.type === 'collection' && (name === 'find' || name === 'findOne') && args.length === 2) {
    const keys = misplacedOptions(args[1]!, read);
    if (keys !== null) {
      const { from, to } = args[1]!;
      problems.push({ from, to, severity: 'error', message: misplacedOptionsText(name, keys) });
    }
  }
  args.forEach((arg, i) => {
    const param = entry!.params[i]?.replace('?', '');
    if (param === 'filter' || param === 'update' || param === 'pipeline') {
      problems.push(...operatorProblems(arg, param, read));
    }
  });
  return problems;
}

/** Literals that cannot include or exclude a field. What a name or a call gives is not known here. */
const NOT_FLAGS: ReadonlySet<string> = new Set(['String', 'ObjectExpression', 'ArrayExpression']);

/** Whether the runner is sure to refuse `value` as a projection's: it compares numbers by value, so `1.0` is a 1. */
function isNoFlag(value: SyntaxNode, read: ReadText): boolean {
  if (value.name !== 'Number') return NOT_FLAGS.has(value.name);
  const number = Number(read(value.from, value.to).replaceAll('_', ''));
  return number !== 0 && number !== 1;
}

/** The keys of `node`, when it is an object the runner is sure to refuse as a projection. */
function misplacedOptions(node: SyntaxNode, read: ReadText): string[] | null {
  if (node.name !== 'ObjectExpression') return null;
  const keys: string[] = [];
  let refused = false;
  for (const property of propertiesOf(node)) {
    const key = property.name === 'Property' ? keyOf(property, read) : null;
    if (key === null || !FIND_OPTION_NAMES.has(key.name)) return null;
    keys.push(key.name);
    if (isNoFlag(property.lastChild!, read)) refused = true;
  }
  return refused ? keys : null;
}

function propertiesOf(object: SyntaxNode): SyntaxNode[] {
  const out: SyntaxNode[] = [];
  for (let child = object.firstChild; child !== null; child = child.nextSibling) {
    if (/^[A-Z]/.test(child.name) && !NOT_ARGUMENTS.has(child.name)) out.push(child);
  }
  return out;
}

/** Real names the operator catalog does not hold: modifiers, Extended JSON, and operators newer than it. */
const OTHER_NAMES = (
  '$options $each $position $slice $sort $comment $natural $language $caseSensitive $diacriticSensitive $isolated ' +
  '$ref $id $db $oid $date $numberLong $numberDecimal $numberInt $numberDouble $binary $uuid $timestamp ' +
  '$regularExpression $minKey $maxKey $code $scope $symbol $undefined ' +
  '$within $uniqueDocs $query $orderby $explain $hint $returnKey $showDiskLoc $snapshot ' +
  '$unsetField $toHashedIndexKey $tsSecond $tsIncrement $bitAnd $bitOr $bitXor $bitNot $rankFusion $scoreFusion ' +
  '$score $changeStreamSplitLargeEvent $querySettings $listSampledQueries $listSearchIndexes $minMaxScaler ' +
  '$encStrContains $encStrStartsWith $encStrEndsWith $encStrNormalizedEq $createObjectId $sigmoid ' +
  '$similarityCosine $similarityDotProduct $similarityEuclidean $hash $hexHash $toUUID'
).split(' ');
const KNOWN_NAMES: ReadonlySet<string> = new Set([...OPERATORS.map((op) => op.name), ...OTHER_NAMES]);
/** Below these a `$` key is data or another language's word, not an operator. */
const OPAQUE_KEYS: ReadonlySet<string> = new Set(['$literal', '$jsonSchema', '$search', '$searchMeta', '$vectorSearch']);

/**
 * Operators that are a typo of a real one. A name with nothing close to it may
 * be an operator newer than the list, so it is not reported. In an update only
 * the top level is read: below it are the documents to store.
 */
function operatorProblems(argument: SyntaxNode, param: 'filter' | 'update' | 'pipeline', read: ReadText): ScriptProblem[] {
  const problems: ScriptProblem[] = [];
  const topLevelOnly = param === 'update' && argument.name === 'ObjectExpression';
  const stack: SyntaxNode[] = [argument];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node.name === 'ArrayExpression') stack.push(...propertiesOf(node));
    if (node.name !== 'ObjectExpression') continue;
    for (const property of node.getChildren('Property')) {
      const key = keyOf(property, read);
      if (key === null) continue;
      if (key.name.startsWith('$') && !KNOWN_NAMES.has(key.name)) {
        const nearest = nearestName(key.name, KNOWN_NAMES);
        if (nearest !== null) {
          const message = `unknown operator ${key.name}. Did you mean ${nearest}?`;
          problems.push({ from: key.node.from, to: key.node.to, severity: 'warning', message });
        }
      }
      if (!topLevelOnly && !OPAQUE_KEYS.has(key.name)) stack.push(property.lastChild!);
    }
  }
  return problems;
}
