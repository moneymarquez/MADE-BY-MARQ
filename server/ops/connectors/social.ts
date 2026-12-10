import { FixtureBase, type ConnectorAdapterBase, type ConnectorAuthorization, type GuardSpec } from './base';

// Social publishing capability (first vendor in mind: Buffer). Every
// vendor capability is UNVERIFIED here (the field guide notes Buffer's
// inbox and analytics API availability is unknown).
//
// A draft stays with the provider unpublished. A SCHEDULED post will
// publish by itself, so scheduling needs an `external_send` authorization
// (guardAdapter). There is no "publish now" method.

export interface SocialChannel { id: string; service: 'instagram' | 'facebook' | 'linkedin'; name: string }
export interface SocialPost { id: string; channelId: string; text: string; status: 'draft' | 'scheduled'; scheduledAt: string | null; createdAt: string; idempotencyKey: string }

export type CreatePostInput =
  | { channelId: string; text: string; mode: 'draft'; idempotencyKey: string }
  | { channelId: string; text: string; mode: 'scheduled'; scheduledAt: string; idempotencyKey: string; authorization: ConnectorAuthorization };

export interface SocialConnector extends ConnectorAdapterBase {
  readonly family: 'social';
  listChannels(): Promise<SocialChannel[]>;
  listPosts(i: { channelId: string }): Promise<SocialPost[]>;
  createPost(i: CreatePostInput): Promise<SocialPost>;
  /** Deletes a DRAFT only; a scheduled post is not touched here. */
  deleteDraft(i: { postId: string }): Promise<{ deleted: true }>;
}

export const SOCIAL_GUARDS: GuardSpec<SocialConnector> = {
  // A scheduled post is a publish: the owner approves the channel, the time
  // and the exact text (approval kind publish).
  createPost: (i) => (i.mode === 'draft' ? null : {
    method: 'social.createPost', classes: ['external_send'], budget: false,
    payload: (x) => ({ accountRef: String(x.channelId ?? ''), target: x.scheduledAt == null ? null : String(x.scheduledAt), budgetMinor: 0, content: { text: x.text ?? null, mode: x.mode ?? null, idempotency_key: x.idempotencyKey ?? null } }),
  }),
};

interface State { channels: SocialChannel[]; posts: SocialPost[] }

export class FixtureSocial extends FixtureBase implements SocialConnector {
  readonly family = 'social' as const;
  private get st(): State {
    return this.world.bucket(this.scope, 'social', () => {
      const h = this.short();
      return {
        channels: [
          { id: `ch_${h}_ig`, service: 'instagram', name: `@client_${h}` },
          { id: `ch_${h}_fb`, service: 'facebook', name: `Client ${h}` },
        ],
        posts: [],
      } satisfies State;
    });
  }
  private chan(id: string) { return this.st.channels.find((c) => c.id === id) ?? this.notFound(`Channel ${id}`); }

  async testConnection() {
    this.enter('social', 'testConnection');
    return { ok: true as const, account: `fixture-social-${this.short()}`, detail: `${this.st.channels.length} channels visible` };
  }
  async listChannels() {
    this.enter('social', 'listChannels');
    return this.st.channels.map((c) => ({ ...c }));
  }
  async listPosts(i: { channelId: string }) {
    this.enter('social', 'listPosts');
    const c = this.chan(i.channelId);
    return this.st.posts.filter((p) => p.channelId === c.id).map((p) => ({ ...p }));
  }
  async createPost(i: CreatePostInput) {
    this.enter('social', 'createPost');
    const c = this.chan(i.channelId);
    if (!i.idempotencyKey) this.invalid('An idempotency key is required.');
    const prior = this.st.posts.find((p) => p.idempotencyKey === i.idempotencyKey);
    if (prior) return { ...prior };
    if (!i.text?.trim() || i.text.length > 2200) this.invalid('Post text is 1–2200 characters (fixture limit).');
    let scheduledAt: string | null = null;
    if (i.mode === 'scheduled') {
      const t = Date.parse(i.scheduledAt);
      if (!Number.isFinite(t) || t <= this.now().getTime()) this.invalid('scheduledAt must be a future ISO time.');
      scheduledAt = new Date(t).toISOString();
    } else if (i.mode !== 'draft') this.invalid('mode is draft or scheduled.');
    const p: SocialPost = { id: this.world.nextId('post'), channelId: c.id, text: i.text, status: i.mode, scheduledAt, createdAt: this.now().toISOString(), idempotencyKey: i.idempotencyKey };
    this.st.posts.push(p);
    return { ...p };
  }
  async deleteDraft(i: { postId: string }) {
    this.enter('social', 'deleteDraft');
    const idx = this.st.posts.findIndex((p) => p.id === i.postId);
    if (idx < 0) this.notFound(`Post ${i.postId}`);
    if (this.st.posts[idx].status !== 'draft') this.invalid('Only drafts can be deleted here.');
    this.st.posts.splice(idx, 1);
    return { deleted: true as const };
  }
}
