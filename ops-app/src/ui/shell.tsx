import wordmarkUrl from './assets/wordmark-charcoal.png';

// Brand pieces shared by the sign-in screens. The app shell itself is
// HomeShell in ./home.tsx (master brief §2: no bottom bar, no tablet rail).

export function Wordmark({ className }: { className?: string }) {
  return <img className={className} src={wordmarkUrl} width={640} height={148} alt="Made by Marq" />;
}

export function ModePill({ mode }: { mode: string }) {
  return mode === 'live' ? null : <span className="mode">Test mode</span>;
}
