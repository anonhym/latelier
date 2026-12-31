import { randomUUID } from 'node:crypto';
import { BSONRegExp } from 'bson';
import type { Document } from 'mongodb';
import type {
  EffectiveReferenceRule,
  ReferenceAutodetectCandidate,
  ReferenceAutodetectInput,
  ReferenceResolveInput,
  ReferenceResolveResult,
  ReferenceRule,
  ReferenceRuleCreateInput,
  ReferenceRuleUpdateInput,
  RefsOverrideInput,
  SettingOwner,
} from '@shared/types';
import { NotFoundError, ValidationError } from '../errors.ts';
import { effectiveRules } from './effectiveRules.ts';
import { detectCandidateFieldsFromDocs, matchCandidates } from './referenceCandidates.ts';
import { targetFieldProblem } from './familyExportFormat.ts';
import { classifyMongoOpError } from '../mongo/errors.ts';
import { ejsonEncode, parseEjsonField } from '../mongo/ejson.ts';
import type { MongoPool } from '../mongo/MongoPool.ts';
import { matchKey, pairInSourceOrder, valuesAtPath } from './referencePairing.ts';
import { documentToShow, EXACT_BSON, RAW_BSON } from '../mongo/storedDocument.ts';
import { PROBE_TIMEOUT_MS, QUERY_TIMEOUT_MS, queryBounds, STATS_TIMEOUT_MS } from '../mongo/timeouts.ts';
import { ownSet } from '../ownProperty.ts';
import type {
  ReferenceRuleInsert,
  ReferenceRulePatch,
  ReferenceRulesRepo,
} from '../db/repositories/ReferenceRulesRepo.ts';

function nowIso(): string {
  return new Date().toISOString();
}

/** True when a projection already carries `path`, whole or through a parent. */
function projectionCovers(fields: string[], path: string): boolean {
  return fields.some((f) => f === path || path.startsWith(`${f}.`));
}

function normalizeProjection(projection: string[] | undefined): string[] {
  if (!projection) return [];
  return Array.from(new Set(projection.map((p) => p.trim()).filter((p) => p.length > 0)));
}

export function projectionToMongo(fields: string[]): Record<string, 1> | undefined {
  if (fields.length === 0) return undefined;
  const out: Record<string, 1> = {};
  for (const f of fields) ownSet(out, f, 1);
  // Always carry `_id` so the drawer can render a stable identifier.
  out._id = 1;
  return out;
}

// Re-exported so the editor's callers keep importing it from here.
export { detectCandidateFieldsFromDocs };

function buildInsert(input: ReferenceRuleCreateInput): ReferenceRuleInsert {
  const now = nowIso();
  return {
    id: randomUUID(),
    owner: input.owner,
    source_db: input.sourceDb,
    source_collection: input.sourceCollection,
    source_field: input.sourceField,
    target_db: input.targetDb,
    target_collection: input.targetCollection,
    target_field: input.targetField ?? '_id',
    projection_json: JSON.stringify(normalizeProjection(input.projection)),
    display_template: input.displayTemplate === undefined || input.displayTemplate === '' ? null : input.displayTemplate,
    enabled: input.enabled === false ? 0 : 1,
    created_at: now,
    updated_at: now,
  };
}

/** A value MongoDB reads as a condition when it stands in a filter bare. */
function readsAsCondition(value: unknown): boolean {
  if (value instanceof RegExp || value instanceof BSONRegExp) return true;
  return typeof value === 'object' && value !== null && (Object.keys(value)[0]?.startsWith('$') ?? false);
}

/**
 * The filter for documents whose `field` holds `value`, or one of its elements
 * when it is an array. Undefined when there is nothing to look for: a null
 * refers to nothing, while MongoDB would match it to every document without the
 * field. `$eq` takes any stored value as it is; `$in` takes a regex as a
 * pattern and refuses an object whose name starts with `$`.
 */
function holding(field: string, value: unknown): Document | undefined {
  if (!Array.isArray(value)) return value == null ? undefined : { [field]: { $eq: value } };
  const values = value.filter((v) => v != null);
  if (values.length === 0) return undefined;
  const conditions = values.filter(readsAsCondition);
  const any = { [field]: { $in: values.filter((v) => !readsAsCondition(v)) } };
  return conditions.length === 0 ? any : { $or: [any, ...conditions.map((v) => ({ [field]: { $eq: v } }))] };
}

export class ReferenceRulesService {
  private repo: ReferenceRulesRepo;
  private pool: MongoPool;

  constructor(repo: ReferenceRulesRepo, pool: MongoPool) {
    this.repo = repo;
    this.pool = pool;
  }

  /** The rules a Connection owns itself, Family-shared ones left out. */
  list(connectionId: string): ReferenceRule[] {
    return this.repo.listByOwner({ connectionId });
  }

  /** One Collection's rules a Connection owns itself, Family-shared ones left out. */
  listForCollection(
    connectionId: string,
    sourceDb: string,
    sourceCollection: string,
  ): ReferenceRule[] {
    return this.repo.listForOwnerCollection({ connectionId }, sourceDb, sourceCollection);
  }

  /**
   * What a Connection uses: its own rules, then its Family's shared rules that
   * it does not override. Every surface that reads rules goes through here.
   */
  effective(
    connectionId: string,
    dbName?: string,
    collection?: string,
  ): EffectiveReferenceRule[] {
    const familyId = this.repo.familyIdOfConnection(connectionId);
    const read = (owner: SettingOwner): ReferenceRule[] =>
      dbName !== undefined && collection !== undefined
        ? this.repo.listForOwnerCollection(owner, dbName, collection)
        : this.repo.listByOwner(owner);
    return effectiveRules(
      read({ connectionId }),
      familyId === null ? [] : read({ familyId }),
    );
  }

  get(id: string): ReferenceRule {
    return this.repo.findByIdOrThrow(id);
  }

  create(input: ReferenceRuleCreateInput): ReferenceRule {
    return this.repo.insert(buildInsert(input));
  }

  /**
   * Replace a shared rule on one Connection, or switch it off there. The
   * Override is a Connection-owned row with the shared rule's key; asking
   * again for the same key updates it.
   */
  override(input: RefsOverrideInput): ReferenceRule {
    const shared = this.repo.findByIdOrThrow(input.sharedRuleId);
    if (!('familyId' in shared.owner)) {
      throw new ValidationError(`reference rule ${shared.id} is not a shared rule`);
    }
    if (!this.repo.connectionExists(input.connectionId)) {
      throw new NotFoundError(`connection ${input.connectionId} not found`);
    }
    if (this.repo.familyIdOfConnection(input.connectionId) !== shared.owner.familyId) {
      throw new ValidationError(
        `reference rule ${shared.id} is not shared with connection ${input.connectionId}`,
      );
    }
    const own = this.repo
      .listForOwnerCollection({ connectionId: input.connectionId }, shared.sourceDb, shared.sourceCollection)
      .find((r) => r.sourceField === shared.sourceField);
    if (own) return this.update(own.id, input.patch);
    return this.repo.insert(
      buildInsert({
        owner: { connectionId: input.connectionId },
        sourceDb: shared.sourceDb,
        sourceCollection: shared.sourceCollection,
        sourceField: shared.sourceField,
        targetDb: input.patch.targetDb ?? shared.targetDb,
        targetCollection: input.patch.targetCollection ?? shared.targetCollection,
        targetField: input.patch.targetField ?? shared.targetField,
        projection: input.patch.projection ?? shared.projection,
        displayTemplate: input.patch.displayTemplate ?? shared.displayTemplate,
        enabled: input.patch.enabled ?? shared.enabled,
      }),
    );
  }

  /** Delete a Connection's Override so the shared rule takes over again. */
  resetToShared(id: string): void {
    const rule = this.repo.findByIdOrThrow(id);
    if (!('connectionId' in rule.owner)) {
      throw new ValidationError(`reference rule ${id} is not owned by a connection`);
    }
    const familyId = this.repo.familyIdOfConnection(rule.owner.connectionId);
    const shared =
      familyId === null
        ? undefined
        : this.repo
            .listForOwnerCollection({ familyId }, rule.sourceDb, rule.sourceCollection)
            .find((r) => r.sourceField === rule.sourceField);
    if (!shared) throw new ValidationError(`reference rule ${id} does not override a shared rule`);
    this.delete(id);
  }

  update(id: string, patch: ReferenceRuleUpdateInput): ReferenceRule {
    const sqlPatch: ReferenceRulePatch = { updated_at: nowIso() };
    if (patch.targetDb !== undefined) sqlPatch.target_db = patch.targetDb;
    if (patch.targetCollection !== undefined) sqlPatch.target_collection = patch.targetCollection;
    if (patch.targetField !== undefined) sqlPatch.target_field = patch.targetField;
    if (patch.projection !== undefined) {
      sqlPatch.projection_json = JSON.stringify(normalizeProjection(patch.projection));
    }
    if (patch.displayTemplate !== undefined) {
      sqlPatch.display_template = patch.displayTemplate === '' ? null : patch.displayTemplate;
    }
    if (patch.enabled !== undefined) sqlPatch.enabled = patch.enabled ? 1 : 0;
    return this.repo.update(id, sqlPatch);
  }

  delete(id: string): void {
    const changes = this.repo.deleteById(id);
    if (changes === 0) throw new NotFoundError(`reference rule ${id} not found`);
  }

  async resolve(input: ReferenceResolveInput): Promise<ReferenceResolveResult> {
    const stored = this.repo.findByIdOrThrow(input.ruleId);
    const connectionId = this.connectionToResolveOn(stored, input.connectionId);
    // The rule in effect on this Connection: an Override stands in for the
    // shared rule it replaces, and a rule nothing resolves to is refused.
    const rule = this.effective(connectionId, stored.sourceDb, stored.sourceCollection).find(
      (r) => r.id === stored.id || r.sharedRuleId === stored.id,
    );
    if (!rule) {
      throw new ValidationError(`reference rule ${stored.id} does not apply to connection ${connectionId}`);
    }
    // A row saved before the handlers refused such a field is still never run as an operator query.
    const fieldProblem = targetFieldProblem(rule.targetField);
    if (fieldProblem !== null) throw new ValidationError(`reference rule ${stored.id}: ${fieldProblem}`);
    const value = parseEjsonField<unknown>(input.valueEjson, 'valueEjson');
    const db = await this.pool.readDb(connectionId, rule.targetDb);
    const coll = db.collection(rule.targetCollection);
    const projection = projectionToMongo(rule.projection);
    const t0 = Date.now();
    const bounds = queryBounds(QUERY_TIMEOUT_MS, coll.db.client.options.socketTimeoutMS);
    try {
      // Array source value → match any element via $in, then order results to
      // follow the source array so the renderer can show "first ref". A match
      // that pairs with no source value is kept, after the ordered ones.
      const filter = holding(rule.targetField, value);
      if (!filter) return { ruleId: input.ruleId, found: false, documents: [], durationMs: Date.now() - t0 };
      if (Array.isArray(value)) {
        const docs = (await coll.find(filter, { ...RAW_BSON, projection, ...bounds }).toArray()).map(documentToShow);
        // The pairing reads each document's targetField. When the user's
        // projection leaves it out, read it in a second query that only pairs
        // and is never shown, so a projection that overlaps the path cannot
        // collide and the field cannot leak into what the user sees.
        let keyDocs: unknown[] = docs;
        if (projection && !projectionCovers(rule.projection, rule.targetField)) {
          const keyed = await coll
            .find(filter, { ...EXACT_BSON, projection: { [rule.targetField]: 1 }, ...bounds })
            .toArray();
          const keyedById = new Map(keyed.map((k) => [matchKey(k._id), k]));
          keyDocs = docs.map((d) => keyedById.get(matchKey(d._id)));
        }
        const ordered = pairInSourceOrder(
          value,
          docs,
          keyDocs.map((k) => valuesAtPath(k, rule.targetField)),
        );
        return {
          ruleId: input.ruleId,
          found: ordered.length > 0,
          documents: ordered.map((d) => ejsonEncode(d, false)),
          durationMs: Date.now() - t0,
        };
      }
      const doc = await coll.findOne(
        filter,
        { ...RAW_BSON, projection, ...bounds },
      );
      return {
        ruleId: input.ruleId,
        found: doc !== null,
        documents: doc ? [ejsonEncode(documentToShow(doc), false)] : [],
        durationMs: Date.now() - t0,
      };
    } catch (err) {
      throw classifyMongoOpError(err);
    }
  }

  /** The Connection a rule is read through: its owner, or the caller's choice for a Family's rule. */
  private connectionToResolveOn(rule: ReferenceRule, requested: string | undefined): string {
    if ('connectionId' in rule.owner) {
      if (requested !== undefined && requested !== rule.owner.connectionId) {
        throw new ValidationError(`reference rule ${rule.id} belongs to another connection`);
      }
      return rule.owner.connectionId;
    }
    if (requested === undefined) {
      throw new ValidationError(`reference rule ${rule.id} is shared: pass the connection to resolve on`);
    }
    if (this.repo.familyIdOfConnection(requested) !== rule.owner.familyId) {
      throw new ValidationError(`reference rule ${rule.id} is not shared with connection ${requested}`);
    }
    return requested;
  }

  async autodetect(input: ReferenceAutodetectInput): Promise<ReferenceAutodetectCandidate[]> {
    const existingSourceFields = new Set(
      this.effective(input.connectionId, input.dbName, input.collection).map((r) => r.sourceField),
    );

    // A failure is reported, not turned into "no candidates": an empty list
    // would tell the user the sample has no reference-like fields when the
    // database was never read. The editor shows the error, and its manual
    // "New rule" path does not depend on this call.
    const db = await this.pool.readDb(input.connectionId, input.dbName);
    const needSample = !input.sampleDocs || input.sampleDocs.length === 0;
    let docs: unknown[];
    let cols: Array<{ name: string }>;
    try {
      [docs, cols] = await Promise.all([
        needSample
          ? db.collection(input.collection).find({}, queryBounds(PROBE_TIMEOUT_MS, db.client.options.socketTimeoutMS)).limit(25).toArray()
          : Promise.resolve(input.sampleDocs ?? []),
        db.listCollections({}, { nameOnly: true, maxTimeMS: STATS_TIMEOUT_MS }).toArray(),
      ]);
    } catch (err) {
      throw classifyMongoOpError(err);
    }
    if (cols.length === 0) return [];
    const collectionNames = new Set(cols.map((c) => c.name));

    return matchCandidates(
      detectCandidateFieldsFromDocs(docs),
      collectionNames,
      input.dbName,
      existingSourceFields,
    );
  }
}
