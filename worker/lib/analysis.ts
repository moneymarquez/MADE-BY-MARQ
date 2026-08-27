import Anthropic from '@anthropic-ai/sdk';
import { QUESTIONS } from './questions';

// The analysis engine for the public audit.
//
// One job: turn a completed questionnaire into the short paragraph a
// business owner sees seconds after submitting. Its purpose is to prove the
// diagnosis is real without being the deliverable — enough that they believe
// a twenty-minute call is worth it, not so much that they can act on it
// alone and never book.
//
// The hard constraints below (no pricing, no named services, no actionable
// steps) are business rules, not style preferences: this text is shown to
// someone who has not been qualified and may be a competitor.

const MODEL = 'claude-opus-5';

export type Answers = Record<string, string>;
export type Confidence = Record<string, string>;

/** Groups the answered questions under their category headings so the model
 *  sees the business the way the questionnaire presented it. */
function buildQA(answers: Answers, confidence: Confidence): string {
  let currentCategory = '';
  let qa = '';
  for (const q of QUESTIONS) {
    if (q.category !== currentCategory) {
      currentCategory = q.category;
      qa += `\n### ${currentCategory}\n`;
    }
    const a = (answers[q.key] ?? '').trim();
    if (!a) {
      qa += `\n${q.prompt}\nAnswer: (not answered)\n`;
      continue;
    }
    // Untagged is treated as estimated — the cautious default, since an
    // untagged number is one nobody explicitly stood behind.
    const tag = confidence[q.key] === 'confirmed' ? 'CONFIRMED' : 'ESTIMATED/UNVERIFIED';
    qa += `\n${q.prompt}\nAnswer [${tag}]: ${a}\n`;
  }
  return qa;
}

const SYSTEM = (businessName: string) =>
  `You are writing the short diagnosis a local business owner sees immediately after finishing Made by Marq's ` +
  `free online business audit. The business is "${businessName}". Cristopher will walk them through the detail ` +
  'on a call — your job is to name the real problem credibly enough that they book it.\n\n' +
  'Write ONE paragraph of 40 to 90 words. No headers, no lists, no greeting, no sign-off.\n\n' +
  'It must:\n' +
  '- Name the single core problem their answers actually point to, and wrap that phrase in **double asterisks**. ' +
  'Use exactly one such phrase — a short diagnosis like **visibility, not retention** or **positioning, not effort**, ' +
  'not a whole sentence.\n' +
  '- Show you read their specific answers: refer to their situation concretely enough that it could not be a form letter.\n' +
  '- State that there are a specific number of things to fix first (two, three, or four — pick what their answers ' +
  'support) WITHOUT naming or describing any of them.\n' +
  '- Mention that one of those fixes is free and can be done this week.\n' +
  '- End by pointing at a short call with Cristopher.\n\n' +
  'It must NOT, under any circumstances:\n' +
  '- Mention price, cost, budget, packages, retainers, or what anything is worth.\n' +
  '- Name any specific service, tool, platform, or tactic (no "Google Business Profile", no "SEO", no "post more").\n' +
  '- Explain HOW to fix anything, or give a step they could act on without the call.\n' +
  '- Invent numbers or facts they did not give you.\n\n' +
  'Answers tagged ESTIMATED/UNVERIFIED are rough guesses — you may reason from them, but never quote one back as ' +
  'established fact. Be plain and direct. Do not flatter them, and do not use the words "exciting", ' +
  '"opportunity", or "journey".';

export interface Diagnosis {
  /** The full paragraph, asterisk markers stripped. */
  text: string;
  /** Split so the results screen can emphasise the core phrase without
   *  parsing model output in the browser. */
  pre: string;
  core: string;
  post: string;
}

/** Splits the model's **marked** core phrase out of the paragraph. Falls
 *  back to the whole paragraph as `pre` when the markers are missing, so
 *  the screen still renders correctly rather than showing raw asterisks. */
export function splitDiagnosis(raw: string): Diagnosis {
  const cleaned = raw.trim().replace(/^["']|["']$/g, '');
  const m = cleaned.match(/\*\*(.+?)\*\*/s);
  if (!m) {
    const plain = cleaned.replace(/\*\*/g, '');
    return { text: plain, pre: plain, core: '', post: '' };
  }
  const pre = cleaned.slice(0, m.index ?? 0);
  const core = m[1];
  const post = cleaned.slice((m.index ?? 0) + m[0].length);
  return { text: `${pre}${core}${post}`.replace(/\*\*/g, ''), pre, core, post };
}

export async function generateDiagnosis(
  apiKey: string,
  businessName: string,
  answers: Answers,
  confidence: Confidence,
): Promise<Diagnosis> {
  const anthropic = new Anthropic({ apiKey });
  const response = await anthropic.messages.create({
    model: MODEL,
    max_tokens: 400,
    thinking: { type: 'disabled' },
    output_config: { effort: 'low' },
    system: SYSTEM(businessName),
    messages: [{ role: 'user', content: buildQA(answers, confidence) }],
  });
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  return splitDiagnosis(text);
}
