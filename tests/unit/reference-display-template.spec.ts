import { describe, it, expect } from 'vitest';
import { renderDisplayTemplate } from '../../src/features/references/display';

describe('renderDisplayTemplate', () => {
  it('writes a date in the zone it is given', () => {
    const doc = { at: { $date: '2026-11-18T03:01:24.000Z' } };
    expect(renderDisplayTemplate('at={at}', doc, 'America/New_York')).toBe('at=2026-11-17 22:01:24 EST');
  });

  it('substitutes plain string fields', () => {
    const out = renderDisplayTemplate('{name}', { name: 'alice' }, undefined);
    expect(out).toBe('alice');
  });

  it('substitutes plain number fields', () => {
    const out = renderDisplayTemplate('{name} (qty {qty})', { name: 'alice', qty: 5 }, undefined);
    expect(out).toBe('alice (qty 5)');
  });

  it('walks dotted paths', () => {
    const out = renderDisplayTemplate('{addr.city}', { addr: { city: 'Paris' } }, undefined);
    expect(out).toBe('Paris');
  });

  it.each(['constructor', 'toString', '__proto__', 'addr.constructor'])('prints nothing for {%s} when the document has no such field', (path) => {
    expect(renderDisplayTemplate(`[{${path}}]`, { addr: {} }, undefined)).toBe('[]');
  });

  it('prints a field of its own with such a name', () => {
    expect(renderDisplayTemplate('{constructor}', { constructor: 'Renault' }, undefined)).toBe('Renault');
  });

  it('canonical EJSON $oid → hex string', () => {
    const out = renderDisplayTemplate('id={_id}', {
      _id: { $oid: '507f1f77bcf86cd799439011' },
    }, undefined);
    expect(out).toBe('id=507f1f77bcf86cd799439011');
  });

  it('canonical EJSON $numberInt → numeric string (was JSON.stringified before)', () => {
    const out = renderDisplayTemplate('qty={qty}', {
      qty: { $numberInt: '5' },
    }, undefined);
    expect(out).toBe('qty=5');
  });

  it('canonical EJSON $numberDouble → numeric string', () => {
    const out = renderDisplayTemplate('price={price}', {
      price: { $numberDouble: '3.14' },
    }, undefined);
    expect(out).toBe('price=3.14');
  });

  it('canonical EJSON $numberLong → numeric string', () => {
    const out = renderDisplayTemplate('big={big}', {
      big: { $numberLong: '9007199254740993' },
    }, undefined);
    expect(out).toBe('big=9007199254740993');
  });

  it('canonical EJSON $date → date and time in the zone', () => {
    const out = renderDisplayTemplate('at={at}', {
      at: { $date: '2024-01-15T12:00:00.000Z' },
    }, 'UTC');
    expect(out).toBe('at=2024-01-15 12:00:00 UTC');
  });

  it('missing path renders empty', () => {
    const out = renderDisplayTemplate('{addr.city}', { addr: {} }, undefined);
    expect(out).toBe('');
  });

  it('plain nested object falls back to JSON', () => {
    const out = renderDisplayTemplate('{tags}', { tags: { a: 1, b: 2 } }, undefined);
    expect(out).toBe('{"a":1,"b":2}');
  });
});
