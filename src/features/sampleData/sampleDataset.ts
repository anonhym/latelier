/**
 * The sample shop (W01 §14.7.1): `orders` whose `customerId` and `productId`
 * hold ids of the other two collections, so references have something to
 * follow. Built from a fixed seed: every user gets the same documents, and
 * every `_id` is the same each time.
 *
 * Values are canonical Extended JSON, the form `doc:insertMany` takes.
 */
export const SAMPLE_DB = 'latelier_sample';

export interface SampleCollection {
  name: 'customers' | 'products' | 'orders';
  docs: Record<string, unknown>[];
}

const CUSTOMERS = 50;
const ORDERS = 500;
const DAY_MS = 86_400_000;

const FIRST_NAMES = ['Alice', 'Bruno', 'Chloe', 'Daniel', 'Elena', 'Farid', 'Grace', 'Hugo', 'Ines', 'Jonas'];
const LAST_NAMES = ['Martin', 'Okafor', 'Silva', 'Novak', 'Tanaka'];
const PLACES = [
  ['Montreal', 'Canada'],
  ['Lyon', 'France'],
  ['Lisbon', 'Portugal'],
  ['Osaka', 'Japan'],
  ['Denver', 'United States'],
  ['Leeds', 'United Kingdom'],
] as const;
const MATERIALS = ['Oak', 'Linen', 'Steel', 'Ceramic', 'Cork'];
const GOODS = [
  ['desk', 'Furniture', 24_900],
  ['lamp', 'Lighting', 5_900],
  ['notebook', 'Stationery', 1_200],
  ['mug', 'Kitchen', 1_800],
  ['shelf', 'Furniture', 8_900],
  ['tray', 'Kitchen', 2_600],
] as const;
// Most orders are delivered, as in a real shop: a plain count by status shows something.
const STATUSES = ['delivered', 'delivered', 'delivered', 'shipped', 'paid', 'cancelled'];
const COUPONS = ['WELCOME10', 'SPRING', 'FREESHIP'];

/** mulberry32: a small seeded generator, since `Math.random` cannot be seeded. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** An ObjectId whose timestamp is 2024-01-01 and whose middle byte names the collection. */
const objectId = (kind: string, index: number) => ({
  $oid: `65920080${kind}00000000${index.toString(16).padStart(6, '0')}`,
});
const date = (ms: number) => ({ $date: { $numberLong: String(Math.floor(ms)) } });
const int = (n: number) => ({ $numberInt: String(n) });
const money = (cents: number) => ({ $numberDecimal: (cents / 100).toFixed(2) });

/** In the order they are written: an order is never there before what it points to. */
export function buildSampleData(): SampleCollection[] {
  const random = seeded(38);
  const pick = <T,>(from: readonly T[]): T => from[Math.floor(random() * from.length)]!;
  const between = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));

  const customers = Array.from({ length: CUSTOMERS }, (_, i) => {
    const first = FIRST_NAMES[i % FIRST_NAMES.length]!;
    const last = LAST_NAMES[Math.floor(i / FIRST_NAMES.length)]!;
    const [city, country] = pick(PLACES);
    return {
      _id: objectId('c0', i + 1),
      name: `${first} ${last}`,
      email: `${first}.${last}@example.com`.toLowerCase(),
      address: { city, country },
      newsletter: random() < 0.4,
      createdAt: date(Date.UTC(2024, 0, 1) + random() * 365 * DAY_MS),
    };
  });

  const prices: number[] = [];
  const products = MATERIALS.flatMap((material, m) =>
    GOODS.map(([thing, category, base], g) => {
      const cents = base + m * 500;
      prices.push(cents);
      return {
        _id: objectId('d0', prices.length),
        name: `${material} ${thing}`,
        sku: `${thing.slice(0, 3).toUpperCase()}-${m + 1}${g + 1}`,
        category,
        price: money(cents),
        stock: int(between(0, 120)),
        tags: [material.toLowerCase(), category.toLowerCase()],
      };
    }),
  );

  const orders = Array.from({ length: ORDERS }, (_, i) => {
    const customer = pick(customers);
    const product = Math.floor(random() * products.length);
    const quantity = between(1, 5);
    return {
      _id: objectId('e0', i + 1),
      number: int(1001 + i),
      customerId: customer._id,
      productId: products[product]!._id,
      quantity: int(quantity),
      total: money(prices[product]! * quantity),
      status: pick(STATUSES),
      placedAt: date(Date.UTC(2025, 0, 1) + random() * 365 * DAY_MS),
      shipTo: customer.address,
      // On some orders only, so the schema view has a field that is not always there.
      ...(random() < 0.2 ? { coupon: pick(COUPONS) } : {}),
    };
  });

  return [
    { name: 'customers', docs: customers },
    { name: 'products', docs: products },
    { name: 'orders', docs: orders },
  ];
}
