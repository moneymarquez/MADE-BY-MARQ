import type { MouseEvent } from 'react';
import { navigate } from '../lib';
import { backAction, parentRoute } from './back-route';
import { HIcon } from './home-icons';

/** "‹ Back" under the header on every page below a top-level menu
 *  destination (issue #81). A real link to the parent page, so it works
 *  from the keyboard and without history; a tap steps back through in-app
 *  history when there is some. */
export function BackButton({ path }: { path: string }) {
  const parent = parentRoute(path);
  if (!parent) return null;
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const act = backAction(path, window.history.state);
    if (act?.kind === 'history') window.history.back();
    // No in-app page behind this one: go up to the parent, replacing this
    // entry so a second Back keeps going up instead of looping.
    else navigate(act?.to ?? parent, true);
  };
  return (
    <a className="mbm-back" href={parent} aria-label="Back" onClick={onClick}>
      <HIcon name="chevron" size={20} stroke={2} className="mbm-back-chev" />
      <span>Back</span>
    </a>
  );
}
