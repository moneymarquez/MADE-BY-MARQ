import { FixtureBase, seedInt, type ConnectorAdapterBase, type GuardSpec } from './base';

// Business-listing capability (first vendor in mind: Google Business
// Profile). Changes are DRAFTS only: this interface has no publish method.
// Publishing a listing edit or a review reply is a later, authorized step.
// Every vendor capability is UNVERIFIED here.

export interface WeeklyHours { [day: string]: Array<{ open: string; close: string }> }
export interface Location { id: string; title: string; address: string; hours: WeeklyHours; description: string }
export interface Review { id: string; locationId: string; rating: number; text: string; createdAt: string; reply: string | null }
export interface ListingDraft { draftId: string; locationId: string; kind: 'hours' | 'description' | 'review_reply'; reviewId?: string; before: unknown; after: unknown; status: 'draft'; createdAt: string }

export interface ListingsConnector extends ConnectorAdapterBase {
  readonly family: 'listings';
  listLocations(): Promise<Location[]>;
  draftHoursUpdate(i: { locationId: string; hours: WeeklyHours }): Promise<ListingDraft>;
  draftDescriptionUpdate(i: { locationId: string; description: string }): Promise<ListingDraft>;
  listReviews(i: { locationId: string }): Promise<Review[]>;
  draftReviewReply(i: { locationId: string; reviewId: string; text: string }): Promise<ListingDraft>;
  listDrafts(): Promise<ListingDraft[]>;
}

export const LISTINGS_GUARDS: GuardSpec<ListingsConnector> = {};

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

interface State { locations: Location[]; reviews: Review[]; drafts: ListingDraft[] }

export class FixtureListings extends FixtureBase implements ListingsConnector {
  readonly family = 'listings' as const;
  private get st(): State {
    return this.world.bucket(this.scope, 'listings', () => {
      const h = this.short();
      const s = this.seed();
      const loc: Location = {
        id: `locations/${seedInt(s, 0, 1e6)}`, title: `Client ${h} (main)`, address: `${100 + seedInt(s, 1, 800)} Example St, Testville`,
        hours: Object.fromEntries(DAYS.slice(0, 5).map((d) => [d, [{ open: '09:00', close: '17:00' }]])), description: `Synthetic listing for client ${h}.`,
      };
      return {
        locations: [loc],
        reviews: [
          { id: `${loc.id}/reviews/r1`, locationId: loc.id, rating: 5, text: 'Synthetic five-star review.', createdAt: '2026-01-02T00:00:00.000Z', reply: null },
          { id: `${loc.id}/reviews/r2`, locationId: loc.id, rating: 2, text: 'Synthetic two-star review.', createdAt: '2026-01-03T00:00:00.000Z', reply: null },
        ],
        drafts: [],
      } satisfies State;
    });
  }
  private loc(id: string) { return this.st.locations.find((l) => l.id === id) ?? this.notFound(`Location ${id}`); }
  private draft(d: Omit<ListingDraft, 'draftId' | 'status' | 'createdAt'>): ListingDraft {
    const out: ListingDraft = { ...d, draftId: this.world.nextId('listing_draft'), status: 'draft', createdAt: this.now().toISOString() };
    this.st.drafts.push(out);
    return out;
  }

  async testConnection() {
    this.enter('listings', 'testConnection');
    return { ok: true as const, account: `fixture-listings-${this.short()}`, detail: `${this.st.locations.length} location visible` };
  }
  async listLocations() {
    this.enter('listings', 'listLocations');
    return structuredClone(this.st.locations);
  }
  async draftHoursUpdate(i: { locationId: string; hours: WeeklyHours }) {
    this.enter('listings', 'draftHoursUpdate');
    const l = this.loc(i.locationId);
    for (const [day, spans] of Object.entries(i.hours)) {
      if (!DAYS.includes(day) || !Array.isArray(spans) || spans.some((x) => !HHMM.test(x.open) || !HHMM.test(x.close) || x.close <= x.open)) this.invalid('Hours look like { mon: [{ open: "09:00", close: "17:00" }] }.');
    }
    return this.draft({ locationId: l.id, kind: 'hours', before: structuredClone(l.hours), after: structuredClone(i.hours) });
  }
  async draftDescriptionUpdate(i: { locationId: string; description: string }) {
    this.enter('listings', 'draftDescriptionUpdate');
    const l = this.loc(i.locationId);
    if (!i.description.trim() || i.description.length > 750) this.invalid('A description is 1–750 characters (fixture limit).');
    return this.draft({ locationId: l.id, kind: 'description', before: l.description, after: i.description });
  }
  async listReviews(i: { locationId: string }) {
    this.enter('listings', 'listReviews');
    const l = this.loc(i.locationId);
    return this.st.reviews.filter((r) => r.locationId === l.id).map((r) => ({ ...r }));
  }
  async draftReviewReply(i: { locationId: string; reviewId: string; text: string }) {
    this.enter('listings', 'draftReviewReply');
    const l = this.loc(i.locationId);
    const r = this.st.reviews.find((x) => x.id === i.reviewId && x.locationId === l.id) ?? this.notFound(`Review ${i.reviewId}`);
    if (!i.text.trim() || i.text.length > 4000) this.invalid('A reply is 1–4000 characters.');
    return this.draft({ locationId: l.id, kind: 'review_reply', reviewId: r.id, before: r.reply, after: i.text });
  }
  async listDrafts() {
    this.enter('listings', 'listDrafts');
    return structuredClone(this.st.drafts);
  }
}
