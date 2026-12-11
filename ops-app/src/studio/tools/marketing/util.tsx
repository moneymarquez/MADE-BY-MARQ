import { money } from '../../../lib';
import './marketing.css';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Any = any;

export const PLATFORM_LABEL: Record<string, string> = { meta: 'Meta (Facebook and Instagram)', google: 'Google Ads', tiktok: 'TikTok', organic: 'Organic' };
export const OBJECTIVES = ['awareness', 'traffic', 'leads', 'sales', 'engagement'];
export const FORMATS = ['feed', 'stories', 'reels', 'landing', 'organic'];
export const POST_FORMATS = ['feed', 'stories', 'reels', 'organic'];
export const CHANNELS: Record<string, string> = { instagram: 'Instagram', facebook: 'Facebook', linkedin: 'LinkedIn', tiktok: 'TikTok', google_business: 'Google Business Profile', other: 'Other' };
export const STATUS_LABEL: Record<string, string> = { draft: 'Draft', launch_requested: 'Launch requested', approved_not_launched: 'Approved — not launched' };
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');

/** Dollars typed by a person → minor units (null when empty). */
export function toMinor(v: string): number | null {
  const t = v.trim().replace(/[$,]/g, '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : NaN;
}
export const fromMinor = (m: number | null | undefined) => (m == null ? '' : String(m / 100));
/** Percent typed → basis points. */
export function toBp(v: string): number | null {
  const t = v.trim().replace('%', '');
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= 100 ? Math.round(n * 100) : NaN;
}
export const fromBp = (b: number | null | undefined) => (b == null ? '' : String(b / 100));
export const usd = (m: number | null | undefined) => (m == null ? '—' : money(m));
export const lines = (s: string) => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
export const isHttps = (s: string) => /^https:\/\/\S+$/.test(s.trim());

export function badgeClass(status: string) {
  return status === 'approved' || status === 'approved_not_launched' ? 'ws-badge ok' : status === 'in_review' || status === 'submitted' || status === 'launch_requested' ? 'ws-badge info' : status === 'changes_requested' || status === 'rejected' ? 'ws-badge warn' : 'ws-badge';
}
