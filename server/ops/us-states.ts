// The 50 states and DC: postal code, name and the IANA time zone most of
// the state's population uses (issue #76 §1: Find Leads works in every
// state, not only the seeded ones). States split across zones take the
// zone of the majority; a business with coordinates or a county can be
// refined later. Arizona does not observe daylight saving time, so it is
// America/Phoenix, never America/Denver.

export interface UsState { code: string; name: string; timezone: string }

export const US_STATES: UsState[] = [
  { code: 'AL', name: 'Alabama', timezone: 'America/Chicago' },
  { code: 'AK', name: 'Alaska', timezone: 'America/Anchorage' },
  { code: 'AZ', name: 'Arizona', timezone: 'America/Phoenix' },
  { code: 'AR', name: 'Arkansas', timezone: 'America/Chicago' },
  { code: 'CA', name: 'California', timezone: 'America/Los_Angeles' },
  { code: 'CO', name: 'Colorado', timezone: 'America/Denver' },
  { code: 'CT', name: 'Connecticut', timezone: 'America/New_York' },
  { code: 'DE', name: 'Delaware', timezone: 'America/New_York' },
  { code: 'DC', name: 'District of Columbia', timezone: 'America/New_York' },
  { code: 'FL', name: 'Florida', timezone: 'America/New_York' },
  { code: 'GA', name: 'Georgia', timezone: 'America/New_York' },
  { code: 'HI', name: 'Hawaii', timezone: 'Pacific/Honolulu' },
  { code: 'ID', name: 'Idaho', timezone: 'America/Boise' },
  { code: 'IL', name: 'Illinois', timezone: 'America/Chicago' },
  { code: 'IN', name: 'Indiana', timezone: 'America/Indiana/Indianapolis' },
  { code: 'IA', name: 'Iowa', timezone: 'America/Chicago' },
  { code: 'KS', name: 'Kansas', timezone: 'America/Chicago' },
  { code: 'KY', name: 'Kentucky', timezone: 'America/New_York' },
  { code: 'LA', name: 'Louisiana', timezone: 'America/Chicago' },
  { code: 'ME', name: 'Maine', timezone: 'America/New_York' },
  { code: 'MD', name: 'Maryland', timezone: 'America/New_York' },
  { code: 'MA', name: 'Massachusetts', timezone: 'America/New_York' },
  { code: 'MI', name: 'Michigan', timezone: 'America/Detroit' },
  { code: 'MN', name: 'Minnesota', timezone: 'America/Chicago' },
  { code: 'MS', name: 'Mississippi', timezone: 'America/Chicago' },
  { code: 'MO', name: 'Missouri', timezone: 'America/Chicago' },
  { code: 'MT', name: 'Montana', timezone: 'America/Denver' },
  { code: 'NE', name: 'Nebraska', timezone: 'America/Chicago' },
  { code: 'NV', name: 'Nevada', timezone: 'America/Los_Angeles' },
  { code: 'NH', name: 'New Hampshire', timezone: 'America/New_York' },
  { code: 'NJ', name: 'New Jersey', timezone: 'America/New_York' },
  { code: 'NM', name: 'New Mexico', timezone: 'America/Denver' },
  { code: 'NY', name: 'New York', timezone: 'America/New_York' },
  { code: 'NC', name: 'North Carolina', timezone: 'America/New_York' },
  { code: 'ND', name: 'North Dakota', timezone: 'America/Chicago' },
  { code: 'OH', name: 'Ohio', timezone: 'America/New_York' },
  { code: 'OK', name: 'Oklahoma', timezone: 'America/Chicago' },
  { code: 'OR', name: 'Oregon', timezone: 'America/Los_Angeles' },
  { code: 'PA', name: 'Pennsylvania', timezone: 'America/New_York' },
  { code: 'RI', name: 'Rhode Island', timezone: 'America/New_York' },
  { code: 'SC', name: 'South Carolina', timezone: 'America/New_York' },
  { code: 'SD', name: 'South Dakota', timezone: 'America/Chicago' },
  { code: 'TN', name: 'Tennessee', timezone: 'America/Chicago' },
  { code: 'TX', name: 'Texas', timezone: 'America/Chicago' },
  { code: 'UT', name: 'Utah', timezone: 'America/Denver' },
  { code: 'VT', name: 'Vermont', timezone: 'America/New_York' },
  { code: 'VA', name: 'Virginia', timezone: 'America/New_York' },
  { code: 'WA', name: 'Washington', timezone: 'America/Los_Angeles' },
  { code: 'WV', name: 'West Virginia', timezone: 'America/New_York' },
  { code: 'WI', name: 'Wisconsin', timezone: 'America/Chicago' },
  { code: 'WY', name: 'Wyoming', timezone: 'America/Denver' },
];

export const STATE_CODES = US_STATES.map((s) => s.code);
const BY_CODE = new Map(US_STATES.map((s) => [s.code, s]));
export const usState = (code: string | null | undefined): UsState | null => (code ? BY_CODE.get(code.toUpperCase()) ?? null : null);

// Longest names first so "West Virginia" is matched before "Virginia".
const NAMES = US_STATES.map((s) => s.name.toLowerCase()).sort((a, b) => b.length - a.length);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A trailing state code or name, with an optional ZIP and country, as
 *  directory data appends it to a town ("Mesa, AZ 85201", "Mesa Arizona"). */
export const TRAILING_STATE = new RegExp(`(?:^|[\\s,]+)(?:${[...STATE_CODES.map((c) => c.toLowerCase()), ...NAMES.map(esc)].join('|')})\\.?(?:[\\s,]+\\d{5}(?:-\\d{4})?)?$`, 'i');

/** A state code from "AZ", "Arizona", "US-AZ" or "Maricopa County, AZ". */
export function stateCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const t = raw.trim();
  const direct = usState(t.replace(/^US-/i, ''));
  if (direct) return direct.code;
  const byName = US_STATES.find((s) => s.name.toLowerCase() === t.toLowerCase());
  if (byName) return byName.code;
  const tail = /(?:,|\s)\s*([A-Za-z]{2})\s*$/.exec(t);
  return tail ? usState(tail[1])?.code ?? null : null;
}
