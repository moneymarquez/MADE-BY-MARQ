import { CONTACT_EMAIL, PARTNER_LOGIN_URL } from '../config';

// Fallback for the footer's Partner Login link. When the build knows the
// operations sign-in URL the footer links straight there and this page only
// forwards; when it does not, the page says so instead of pretending.
export default function PartnerLogin() {
  if (PARTNER_LOGIN_URL) {
    window.location.replace(PARTNER_LOGIN_URL);
    return null;
  }
  return (
    <main className="page">
      <div className="wrap" style={{ maxWidth: 640 }}>
        <div className="eyebrow">Partner Login</div>
        <h1>Partner sign-in isn’t connected on this site yet.</h1>
        <p>
          The Made by Marq partner workspace is invitation-only. If you were invited and need access now, email{' '}
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>
      </div>
    </main>
  );
}
