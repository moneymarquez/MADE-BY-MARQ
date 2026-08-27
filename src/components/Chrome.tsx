import type { CSSProperties } from 'react';
import type { Theme } from '../hooks';

// Header, footer, and the wordmark they share. Layout and spacing follow
// the design spec directly.

const wrap: CSSProperties = { maxWidth: 1160, margin: '0 auto' };

function Wordmark({ size = 'header' }: { size?: 'header' | 'footer' }) {
  const isHeader = size === 'header';
  return (
    <span style={{ display: 'flex', alignItems: 'center', gap: 0, position: 'relative', flex: '0 0 auto' }}>
      <span
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-end',
          lineHeight: 1,
          position: 'relative',
          zIndex: 1,
        }}
      >
        <span
          style={{
            fontFamily: "'Helvetica Neue', Helvetica, Arial, sans-serif",
            fontWeight: 700,
            fontSize: isHeader ? 'clamp(13px, 3.2cqw, 15px)' : 13,
            letterSpacing: '-0.03em',
            color: 'var(--logoText)',
          }}
        >
          Made
        </span>
        <span
          style={{
            fontFamily: "'Helvetica Neue', Helvetica, Arial, sans-serif",
            fontSize: isHeader ? 6.5 : 6,
            letterSpacing: isHeader ? '0.17em' : '0.16em',
            color: 'var(--logoSub)',
            marginTop: 3,
            marginRight: isHeader ? '-0.17em' : '-0.16em',
          }}
        >
          BY MARQ
        </span>
      </span>
      <img
        className="mbm-mark"
        src="/marq-mark.png"
        alt="Made by Marq"
        style={{
          width: isHeader ? 'clamp(28px, 6.6cqw, 34px)' : 24,
          height: 'auto',
          objectFit: 'contain',
        }}
      />
    </span>
  );
}

const navLink: CSSProperties = {
  padding: '11px 9px',
  fontSize: 'clamp(13px, 3.4cqw, 15px)',
  fontWeight: 500,
  color: 'var(--t3)',
  whiteSpace: 'nowrap',
};

export function Header({ route }: { route: string }) {
  const link = (href: string, label: string) => (
    <a
      href={`#${href}`}
      className="navlink"
      style={{ ...navLink, color: route === href ? 'var(--color-text)' : 'var(--t3)' }}
      aria-current={route === href ? 'page' : undefined}
    >
      {label}
    </a>
  );

  return (
    <header
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 50,
        background: 'var(--headerBg)',
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        borderBottom: '1px solid var(--color-divider)',
      }}
    >
      <div
        style={{
          ...wrap,
          padding: '10px 16px',
          display: 'flex',
          alignItems: 'center',
          gap: '10px 18px',
          // wrap-reverse keeps the wordmark on the top row when the nav
          // wraps on narrow screens, rather than stranding it underneath.
          flexWrap: 'wrap-reverse',
          justifyContent: 'flex-end',
        }}
      >
        <nav
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 2,
            flexWrap: 'nowrap',
            flex: '1 1 auto',
            justifyContent: 'flex-start',
          }}
        >
          {link('/', 'Home')}
          {link('/how-it-works', 'How It Works')}
          {link('/about', 'About')}
          <a
            href="#/audit"
            className="btn btn-primary"
            style={{
              fontFamily: 'var(--font-heading)',
              fontWeight: 600,
              fontSize: 'clamp(13px, 3.4cqw, 15px)',
              padding: '0 14px',
              minHeight: 46,
              borderRadius: 10,
              marginLeft: 6,
              whiteSpace: 'nowrap',
            }}
          >
            Free Audit
          </a>
        </nav>
        <a href="#/" style={{ display: 'flex', alignItems: 'center', color: 'var(--color-text)', flex: '0 0 auto' }}>
          <Wordmark />
        </a>
      </div>
    </header>
  );
}

export function Footer({ theme, onToggleTheme }: { theme: Theme; onToggleTheme: () => void }) {
  return (
    <footer style={{ borderTop: '1px solid var(--color-divider)' }}>
      <div
        style={{
          ...wrap,
          padding: '34px 20px',
          display: 'flex',
          gap: 24,
          flexWrap: 'wrap',
          alignItems: 'center',
          fontSize: 14,
          color: 'var(--t6)',
        }}
      >
        <Wordmark size="footer" />
        <span>Sandy, Utah</span>
        <a href="#/contact" style={{ color: 'var(--t4)' }}>
          Contact
        </a>
        <a href="#/how-it-works" style={{ color: 'var(--t4)' }}>
          How it works
        </a>
        <button
          type="button"
          onClick={onToggleTheme}
          style={{
            background: 'transparent',
            border: 0,
            padding: 0,
            font: 'inherit',
            color: 'var(--t4)',
            cursor: 'pointer',
          }}
        >
          {theme === 'light' ? 'Dark' : 'Light'} mode
        </button>
        <span style={{ marginLeft: 'auto' }}>A front door to Masterminds by MARQ</span>
      </div>
    </footer>
  );
}
