export const PLACEHOLDER = '—';

const INT_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 0,
});

const ALT_FORMATTER = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Format latitude to 2 decimal places with N/S hemisphere. */
export function formatLatitude(lat: number | null | undefined): string {
  if (!isFiniteNumber(lat)) return PLACEHOLDER;
  const hemisphere = lat < 0 ? 'S' : 'N';
  return `${Math.abs(lat).toFixed(2)}° ${hemisphere}`;
}

/** Format longitude to 2 decimal places with E/W hemisphere. */
export function formatLongitude(lon: number | null | undefined): string {
  if (!isFiniteNumber(lon)) return PLACEHOLDER;
  const hemisphere = lon < 0 ? 'W' : 'E';
  return `${Math.abs(lon).toFixed(2)}° ${hemisphere}`;
}

/** Format latitude/longitude pair to 2 decimal places, or placeholder if either is missing. */
export function formatCoordinates(
  lat: number | null | undefined,
  lon: number | null | undefined,
): string {
  if (!isFiniteNumber(lat) || !isFiniteNumber(lon)) return PLACEHOLDER;
  return `${formatLatitude(lat)}, ${formatLongitude(lon)}`;
}

/** Format ISS altitude in kilometres (1 decimal place). */
export function formatAltitudeKm(altKm: number | null | undefined): string {
  if (!isFiniteNumber(altKm)) return PLACEHOLDER;
  return `${ALT_FORMATTER.format(altKm)} km`;
}

/**
 * Format orbital speed from the live feed's velocity (km/h) alongside its km/s equivalent.
 * Spec format: `27,574 km/h (7.66 km/s)`.
 */
export function formatOrbitalSpeed(velocityKmh: number | null | undefined): string {
  if (!isFiniteNumber(velocityKmh)) return PLACEHOLDER;
  const kmh = INT_FORMATTER.format(Math.round(velocityKmh));
  const kms = (velocityKmh / 3600).toFixed(2);
  return `${kmh} km/h (${kms} km/s)`;
}

/** Format great-circle distance to the home city in whole kilometres. */
export function formatDistanceKm(distanceKm: number | null | undefined): string {
  if (!isFiniteNumber(distanceKm)) return PLACEHOLDER;
  return `${INT_FORMATTER.format(Math.round(distanceKm))} km`;
}

/** Format a compact elapsed age (`18 s`, `2 min`, `6 h`, `2 d`). */
export function formatAge(ageSeconds: number | null | undefined): string {
  if (!isFiniteNumber(ageSeconds)) return PLACEHOLDER;
  const clamped = Math.max(0, ageSeconds);
  if (clamped < 60) {
    return `${Math.round(clamped)} s`;
  }
  if (clamped < 3600) {
    return `${Math.round(clamped / 60)} min`;
  }
  if (clamped < 86_400) {
    return `${Math.round(clamped / 3600)} h`;
  }
  return `${Math.round(clamped / 86_400)} d`;
}

/** Format a Date in 24-hour `HH:MM` format for a given IANA timeZone (defaults to local). */
export function formatTimeHHMM(date: Date, timeZone?: string): string {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}),
  });
  return formatter.format(date);
}

/** Format pass duration in whole minutes (`6 min`). */
export function formatDurationMinutes(durationSeconds: number): string {
  if (!isFiniteNumber(durationSeconds)) return PLACEHOLDER;
  const minutes = Math.max(1, Math.round(durationSeconds / 60));
  return `${minutes} min`;
}

function getCalendarDayKey(date: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '';
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  return `${year}-${month}-${day}`;
}

/** Format pass date label as `Today`, `Tomorrow`, or `Fri 26 Dec`. */
export function formatPassDate(date: Date, now: Date, timeZone?: string): string {
  const targetDay = getCalendarDayKey(date, timeZone);
  const today = getCalendarDayKey(now, timeZone);
  if (targetDay === today) return 'Today';

  const tomorrowDate = new Date(now.getTime() + 86_400_000);
  if (targetDay === getCalendarDayKey(tomorrowDate, timeZone)) return 'Tomorrow';

  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(date);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  return `${weekday} ${day} ${month}`;
}
