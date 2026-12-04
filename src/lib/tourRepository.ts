/**
 * Single data-access point for the site. In the demo it reads local mock files;
 * in production, replace the bodies below with real API/CMS/booking-system calls.
 * Nothing else in the app should import src/data/* directly.
 */
import type { Tour } from '@/types/tour';
import type { Departure, DepartureStatus, DepartureWithStatus } from '@/types/departure';
import toursData from '@/data/tours';
import departuresData from '@/data/departures';
import { createRdv } from '@/lib/rdv';

// Départs, places et prix viennent de la base de démonstration NeuraWeb (gestion : /admin/).
export const booking = createRdv('beyond-mekong');
let priceCache: Promise<Map<string, number>> | null = null;
function livePrices(): Promise<Map<string, number>> {
  priceCache ??= booking.catalog('fr')
    .then((items: { slug: string; price: number }[]) => new Map(items.map((i) => [i.slug, i.price])))
    .catch(() => { priceCache = null; return new Map(); });
  return priceCache as Promise<Map<string, number>>;
}
const priced = (t: Tour, p: Map<string, number>): Tour => (p.has(t.slug) ? { ...t, priceFromEur: p.get(t.slug)! } : t);

const LATENCY_MS = 200;

function delay<T>(value: T): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), LATENCY_MS));
}

export function computeStatus(capacity: number, bookedCount: number): DepartureStatus {
  const remaining = capacity - bookedCount;
  if (remaining <= 0) return 'full';
  if (remaining / capacity <= 0.2) return 'few_left';
  return 'available';
}

export function withStatus(d: Departure): DepartureWithStatus {
  const remaining = Math.max(0, d.capacity - d.bookedCount);
  return { ...d, remaining, status: computeStatus(d.capacity, d.bookedCount) };
}

async function list(): Promise<Tour[]> {
  const p = await livePrices();
  return toursData.map((t) => priced(t, p));
}

async function getBySlug(slug: string): Promise<Tour | null> {
  const t = toursData.find((x) => x.slug === slug);
  return t ? priced(t, await livePrices()) : null;
}

async function listDepartures(slug: string): Promise<DepartureWithStatus[]> {
  try {
    const live: { id: string; date: string; capacity: number; remaining: number }[] = await booking.departures(slug);
    return live.map((d) => withStatus({ id: d.id, tourSlug: slug, startDate: d.date, capacity: d.capacity, bookedCount: d.capacity - d.remaining }));
  } catch { /* API injoignable : départs d'exemple */ }
  const today = new Date().toISOString().slice(0, 10);
  const rows = departuresData
    .filter((d) => d.tourSlug === slug && d.startDate >= today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate))
    .map(withStatus);
  return delay(rows);
}

export const tourRepository = { list, getBySlug, listDepartures };
