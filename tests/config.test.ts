import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { ConfigError, loadConfig } from '../server/config';

const base = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k' };

describe('backend mode', () => {
  it('auto: no credentials at all means disabled, not a crash', () => {
    const cfg = loadConfig({});
    expect(cfg.backendMode).toBe('disabled');
    expect(cfg.env.SUPABASE_URL).toBe('');
    expect(cfg.env.SUPABASE_SERVICE_ROLE_KEY).toBe('');
    expect(cfg.ignoredCredentials).toEqual([]);
  });

  it('auto: both Supabase values means live', () => {
    expect(loadConfig(base).backendMode).toBe('live');
  });

  it('auto: only one Supabase value is an error, not a silent downgrade', () => {
    expect(() => loadConfig({ SUPABASE_URL: 'https://x.supabase.co' })).toThrow(/SUPABASE_SERVICE_ROLE_KEY is missing/);
    expect(() => loadConfig({ SUPABASE_SERVICE_ROLE_KEY: 'k' })).toThrow(/SUPABASE_URL is missing/);
  });

  it('disabled: ignores and drops every credential, even if set', () => {
    const cfg = loadConfig({
      ...base,
      BACKEND_MODE: 'disabled',
      ANTHROPIC_API_KEY: 'sk-ant-x',
      RESEND_API_KEY: 're_x',
      RESEND_FROM_EMAIL: 'a@b.co',
    });
    expect(cfg.backendMode).toBe('disabled');
    expect(cfg.env).toEqual({
      SUPABASE_URL: '',
      SUPABASE_SERVICE_ROLE_KEY: '',
      ANTHROPIC_API_KEY: undefined,
      RESEND_API_KEY: undefined,
      RESEND_FROM_EMAIL: undefined,
      NOTIFY_EMAIL: undefined,
      BOOKING_TIMEZONE: 'America/Denver',
    });
    expect(cfg.ignoredCredentials).toEqual([
      'SUPABASE_URL',
      'SUPABASE_SERVICE_ROLE_KEY',
      'ANTHROPIC_API_KEY',
      'RESEND_API_KEY',
      'RESEND_FROM_EMAIL',
    ]);
  });

  it('is case-insensitive and rejects unknown values', () => {
    expect(loadConfig({ BACKEND_MODE: 'Disabled' }).backendMode).toBe('disabled');
    expect(() => loadConfig({ BACKEND_MODE: 'off' })).toThrow(/BACKEND_MODE/);
  });
});

describe('loadConfig', () => {
  it('in live mode, fails fast naming every missing Supabase variable', () => {
    expect(() => loadConfig({ BACKEND_MODE: 'live' })).toThrow(ConfigError);
    try {
      loadConfig({ BACKEND_MODE: 'live', SUPABASE_URL: '  ' });
      expect.unreachable();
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
    expect(cfg.backendMode).toBe('live');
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
