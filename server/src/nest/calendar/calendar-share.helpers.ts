/**
 * The shareable calendar feed (#3418), built by allow-list rather than by
 * naming what to drop: a booking type, an event property or a booking field
 * that TREK gains later stays out of the feed until somebody adds it here.
 */

/** The bookings a shareable calendar shows: the stays, and the flights and trains between them. */
export const SHARE_RESERVATION_TYPES: ReadonlySet<string> = new Set(['flight', 'train', 'hotel']);

/** The only properties a shareable event keeps. LOCATION and GEO go, with the addresses they carry. */
const SHARE_EVENT_PROPERTIES: ReadonlySet<string> = new Set([
  'BEGIN',
  'END',
  'UID',
  'DTSTAMP',
  'DTSTART',
  'DTEND',
  'SUMMARY',
  'DESCRIPTION',
]);

/** One unfolded VEVENT block, keeping only the lines of the properties above. */
export function keepShareProperties(event: string): string {
  return event
    .split('\r\n')
    .filter((line) => SHARE_EVENT_PROPERTIES.has(/^[A-Z-]+(?=[:;])/.exec(line)?.[0] ?? ''))
    .map((line) => `${line}\r\n`)
    .join('');
}

interface ShareEndpoint {
  sequence: number;
  code?: string | null;
  name?: string | null;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);

/**
 * What a shareable flight or train event says about itself: the carrier and its
 * flight or train number, and the route by airport code or station. Nothing
 * else the booking holds, so no confirmation number, seat, price or note.
 */
export function shareTransportDescription(
  meta: Record<string, unknown>,
  endpoints: readonly ShareEndpoint[] = [],
): string {
  const legs = Array.isArray(meta.legs) ? (meta.legs as Record<string, unknown>[]) : [];
  const carrier = [text(meta.airline), text(meta.flight_number) ?? text(meta.train_number)].filter(Boolean).join(' ');
  let stops: (string | null)[];
  if (legs.length > 1) stops = [text(legs[0]?.from), ...legs.map((leg) => text(leg?.to))];
  else if (text(meta.departure_airport) || text(meta.arrival_airport))
    stops = [text(meta.departure_airport), text(meta.arrival_airport)];
  else stops = [...endpoints].sort((a, b) => a.sequence - b.sequence).map((e) => text(e.code) ?? text(e.name));
  const route = stops.filter((stop): stop is string => stop !== null);
  return [carrier || null, route.length > 1 ? `Route: ${route.join(' → ')}` : null].filter(Boolean).join('\n');
}
