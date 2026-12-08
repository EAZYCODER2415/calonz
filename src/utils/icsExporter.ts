import type { ExtractedEvent } from './types';

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function foldIcsLine(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [];
  let offset = 0;
  chunks.push(line.slice(0, 75));
  offset = 75;
  while (offset < line.length) {
    chunks.push(' ' + line.slice(offset, offset + 74));
    offset += 74;
  }
  return chunks.join('\r\n');
}

function formatUtcTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}` +
    `${pad(date.getUTCMonth() + 1)}` +
    `${pad(date.getUTCDate())}T` +
    `${pad(date.getUTCHours())}` +
    `${pad(date.getUTCMinutes())}` +
    `${pad(date.getUTCSeconds())}Z`
  );
}

function formatYyyymmddLocal(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

function parseDateOnlyToYyyymmdd(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (match) {
    return `${match[1]}${match[2]}${match[3]}`;
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : formatYyyymmddLocal(d);
}

function addDaysToYyyymmdd(yyyymmdd: string, days: number): string {
  const year = Number(yyyymmdd.slice(0, 4));
  const month = Number(yyyymmdd.slice(4, 6)) - 1;
  const day = Number(yyyymmdd.slice(6, 8));
  const next = new Date(year, month, day + days);
  return formatYyyymmddLocal(next);
}

/**
 * Generate a valid RFC 5545 iCalendar (.ics) string for timed or all-day events.
 */
export function buildIcsContent(event: ExtractedEvent): string {
  const nowStamp = formatUtcTimestamp(new Date());
  const uid = `${event.submissionId || `f2c-${Date.now()}`}@form2cal.local`;

  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Form2Cal//Browser Extension//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${nowStamp}`,
  ];

  if (event.isAllDay || !event.startISO) {
    const startDay =
      (event.startISO ? parseDateOnlyToYyyymmdd(event.startISO) : null) ??
      formatYyyymmddLocal(new Date());
    const endDay =
      (event.endISO ? parseDateOnlyToYyyymmdd(event.endISO) : null) ??
      addDaysToYyyymmdd(startDay, 1);

    lines.push(`DTSTART;VALUE=DATE:${startDay}`);
    lines.push(`DTEND;VALUE=DATE:${endDay <= startDay ? addDaysToYyyymmdd(startDay, 1) : endDay}`);
  } else {
    const startDate = new Date(event.startISO);
    const validStart = Number.isNaN(startDate.getTime()) ? new Date() : startDate;

    let validEnd: Date;
    if (event.endISO) {
      const parsedEnd = new Date(event.endISO);
      validEnd =
        !Number.isNaN(parsedEnd.getTime()) && parsedEnd.getTime() > validStart.getTime()
          ? parsedEnd
          : new Date(validStart.getTime() + 60 * 60 * 1000);
    } else {
      validEnd = new Date(validStart.getTime() + 60 * 60 * 1000);
    }

    lines.push(`DTSTART:${formatUtcTimestamp(validStart)}`);
    lines.push(`DTEND:${formatUtcTimestamp(validEnd)}`);
  }

  lines.push(`SUMMARY:${escapeIcsText(event.title || 'Untitled Event')}`);

  if (event.location) {
    lines.push(`LOCATION:${escapeIcsText(event.location)}`);
  }

  const descParts: string[] = [];
  if (event.description) descParts.push(event.description);
  if (event.organizerContact && !event.description?.includes(event.organizerContact)) {
    descParts.push(`Organizer: ${event.organizerContact}`);
  }
  if (event.sourceUrl && !event.description?.includes(event.sourceUrl)) {
    descParts.push(`Registered via: ${event.sourceUrl}`);
  }

  if (descParts.length > 0) {
    lines.push(`DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`);
  }

  if (event.sourceUrl) {
    lines.push(`URL:${event.sourceUrl}`);
  }

  lines.push('END:VEVENT', 'END:VCALENDAR');

  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

function buildIcsFilename(event: ExtractedEvent): string {
  const slug = (event.title || 'event')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  const datePart = event.startISO ? event.startISO.slice(0, 10).replace(/[^0-9-]/g, '') : '';
  return `${slug || 'event'}${datePart ? `-${datePart}` : ''}.ics`;
}

/**
 * Trigger a client-side .ics file download without requiring extra extension permissions.
 */
export function downloadIcsFile(event: ExtractedEvent): void {
  const content = buildIcsContent(event);
  const blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
  const objectUrl = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = buildIcsFilename(event);
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();

  window.setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(objectUrl);
  }, 500);
}
