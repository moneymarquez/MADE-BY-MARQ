import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter/index.css';
import './styles.css';
import { useHashRoute } from './lib';
import { GuestQuestionnaire } from './questionnaire-flow';

// The client's private questionnaire link (G1, master brief §6 / MB-6.7):
// questionnaire.html#/q/<token>. A separate entry from the client portal so
// it needs no account and loads only what the questionnaire uses. Links made
// before G1 (portal.html#/q/<token>) keep working on the portal's own page.

function App() {
  const [route] = useHashRoute();
  const token = /^\/q\/([A-Za-z0-9_-]{20,100})$/.exec(route)?.[1];
  if (token) return <GuestQuestionnaire token={token} />;
  return (
    <div className="qf">
      <main id="main" className="qf-main">
        <h1>Business questionnaire</h1>
        <p className="qf-note">This link is not complete. Open the full link from our message, or reply to it and we will send a fresh one.</p>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
