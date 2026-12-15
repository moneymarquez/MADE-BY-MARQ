// Editorial photographs for The Dispatch, keyed by article id. Kept apart from
// learn.ts so the content module stays free of asset imports (the tests and
// the worker typecheck import it from Node).
import lead from './assets/learn-lead-ai-search.webp';
import fiveSeconds from './assets/learn-note-five-seconds.webp';
import mapsLocal from './assets/learn-note-maps-local.webp';
import leadsCold from './assets/learn-note-leads-cold.webp';

export interface LearnImage {
  src: string;
  alt: string;
  width: number;
  height: number;
}

export const LEARN_IMAGES: Record<string, LearnImage> = {
  'ai-clicks-go-to-websites': {
    src: lead,
    alt: 'A black phone, a cup of coffee and a brass pen on warm stone, with leaf shadows falling across them in low sun.',
    width: 1280,
    height: 720,
  },
  'first-five-seconds': {
    src: fiveSeconds,
    alt: 'A laptop open on a wooden desk beside a small black vase, with window light falling across the wall behind.',
    width: 1152,
    height: 864,
  },
  'maps-beats-word-of-mouth': {
    src: mapsLocal,
    alt: 'The corner of a small shop in late sun, with a glass door under a dark awning and an olive tree in a clay pot out front.',
    width: 1152,
    height: 864,
  },
  'leads-go-cold': {
    src: leadsCold,
    alt: 'A leather notebook, a phone and a brass pen on a dark wooden desk in slanting afternoon light.',
    width: 1152,
    height: 864,
  },
};
