import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { ConfigError, loadConfig } from '../server/config';

const base = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' };

describe('loadConfig', () => {
  it('fails fast, naming every missing required variable', () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    try {
      loadConfig({ SUPABASE_URL: '  ' });
    } catch (err) {
      expect((err as Error).message).toContain('SUPABASE_URL is required');
      expect((err as Error).message).toContain('SUPABASE_SERVICE_ROLE_KEY is required');
    }
  });

  it('never includes secret values in its error message', () => {
    try {
      loadConfig({ SUPABASE_SERVICE_ROLE_KEY: 'super-secret-value', SUPABASE_URL: 'not a url' });
      expect.unreachable();
    } catch (err) {
      expect((err as Error).message).not.toContain('super-secret-value');
    }
  });

  it('applies defaults matching the Worker', () => {
    const cfg = loadConfig(base);
    expect(cfg.port).toBe(3000);
    expect(cfg.host).toBe('0.0.0.0');
    expect(cfg.staticDir).toBe(resolve('dist'));
    expect(cfg.env.BOOKING_TIMEZONE).toBe('America/Denver');
    expect(cfg.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it('treats blank optional values as unset and strips a trailing slash from SUPABASE_URL', () => {
    const cfg = loadConfig({ ...base, SUPABASE_URL: 'https://x.supabase.co/', RESEND_API_KEY: '', NOTIFY_EMAIL: ' ' });
    expect(cfg.env.SUPABASE_URL).toBe('https://x.supabase.co');
    expect(cfg.env.RESEND_API_KEY).toBeUndefined();
    expect(cfg.env.NOTIFY_EMAIL).toBeUndefined();
  });

  it('rejects an invalid timezone or port', () => {
    expect(() => loadConfig({ ...base, BOOKING_TIMEZONE: 'Mountain' })).toThrow(/BOOKING_TIMEZONE/);
    expect(() => loadConfig({ ...base, PORT: 'eighty' })).toThrow(/PORT/);
  });
});
