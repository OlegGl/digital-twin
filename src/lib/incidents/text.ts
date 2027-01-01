/** Small text helpers shared by the incident service and its screens. Pure. */

/** "Whole Foods Market · Level 1" — without saying the structure twice when the floor is named after it. */
export function placeText(structureName?: string | null, floorName?: string | null): string {
  if (structureName && floorName && floorName.toLowerCase().includes(structureName.toLowerCase())) return floorName;
  return [structureName, floorName].filter(Boolean).join(' · ');
}

const TIME_TOKEN = /\{time:([^}]+)\}/g;

/** Timeline texts carry times as `{time:<ISO>}` so each reader sees them in their own time zone. */
export function renderTimes(text: string, format: (iso: string) => string): string {
  return text.replace(TIME_TOKEN, (_, iso: string) => format(iso));
}

export const STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  investigating: 'Investigating',
  dispatched: 'Work order sent',
  in_progress: 'Work in progress',
  resolved: 'Resolved',
  closed: 'Closed',
};

export const ORDER_STATUS_LABEL: Record<string, string> = {
  requested: 'Waiting for the technician',
  assigned: 'Accepted',
  in_progress: 'In progress',
  on_hold: 'On hold',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

export const PRIORITY_LABEL: Record<string, string> = { emergency: 'Emergency', high: 'High', normal: 'Normal', low: 'Low' };
