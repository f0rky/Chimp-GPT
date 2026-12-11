'use strict';

const ZONES = ['Australia/Sydney', 'Pacific/Auckland'];
const ZONE_LABELS = ['Syd', 'Auck'];

function validDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

/**
 * Format a single zone's time for dual-zone display.
 * Returns { day: "11 Dec", time: "8:09pm", label: "Syd" }.
 */
function zoneParts(date, zone, label) {
  const day = date.toLocaleString('en-NZ', { timeZone: zone, day: 'numeric', month: 'short' });
  const time = date
    .toLocaleString('en-NZ', { timeZone: zone, hour: 'numeric', minute: '2-digit', hour12: true })
    .replace(/\s?(am|pm)/i, m => m.trim().toLowerCase());
  return { day, time, label };
}

/**
 * Format a timestamp as a compact dual-timezone string.
 *
 * Same day:   "11 Dec 8:09pm Syd / 10:09pm Auck"
 * Cross-midnight: "11 Dec 11:59pm Syd / 12 Jan 12:59am Auck"
 */
function formatLocalTimes(value) {
  const date = validDate(value);
  if (!date) return 'time unavailable';

  const parts = ZONES.map((zone, i) => zoneParts(date, zone, ZONE_LABELS[i]));

  if (parts[0].day === parts[1].day) {
    return `${parts[0].day} ${parts[0].time} ${parts[0].label} / ${parts[1].time} ${parts[1].label}`;
  }
  return `${parts[0].day} ${parts[0].time} ${parts[0].label} / ${parts[1].day} ${parts[1].time} ${parts[1].label}`;
}

/**
 * Format two timestamps compactly in the footer.
 *
 * When both share the same calendar day, the date is shown once and the
 * times are merged: "11 Dec src 8:09pm → conf 8:10pm Syd / 10:09pm → 10:10pm Auck"
 * When days differ, each gets its own date.
 */
function formatDualTimestamps(sourceMs, fetchMs, fetchLabel = 'conf') {
  const src = validDate(sourceMs);
  const fetched = validDate(fetchMs);
  if (!src) return 'time unavailable';
  if (!fetched) return formatLocalTimes(src);

  const sp = ZONES.map((zone, i) => zoneParts(src, zone, ZONE_LABELS[i]));
  const fp = ZONES.map((zone, i) => zoneParts(fetched, zone, ZONE_LABELS[i]));
  const sameDay = sp[0].day === fp[0].day && sp[1].day === fp[1].day;

  if (sameDay) {
    // Same calendar day in both zones — merge times
    return sp[0].day === sp[1].day
      ? `${sp[0].day} src ${sp[0].time}→${fp[0].time} ${sp[0].label} / ${sp[1].time}→${fp[1].time} ${sp[1].label}`
      : `${sp[0].day} src ${sp[0].time}→${fp[0].time} ${sp[0].label} / ${sp[1].day} ${sp[1].time}→${fp[1].time} ${sp[1].label}`;
  }

  // Different days — keep them separate with labels
  const srcStr =
    sp[0].day === sp[1].day
      ? `${sp[0].day} src ${sp[0].time} ${sp[0].label} / ${sp[1].time} ${sp[1].label}`
      : `src ${sp[0].day} ${sp[0].time} ${sp[0].label} / ${sp[1].day} ${sp[1].time} ${sp[1].label}`;
  const fetchStr =
    fp[0].day === fp[1].day
      ? `${fp[0].day} ${fetchLabel} ${fp[0].time} ${fp[0].label} / ${fp[1].time} ${fp[1].label}`
      : `${fetchLabel} ${fp[0].day} ${fp[0].time} ${fp[0].label} / ${fp[1].day} ${fp[1].time} ${fp[1].label}`;
  return `${srcStr} · ${fetchStr}`;
}

module.exports = { formatLocalTimes, formatDualTimestamps, validDate };
