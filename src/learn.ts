// The Learn journal ("The Dispatch"): short news briefs on local search, web
// design and automation, plus longer field notes. Every news item names its
// source and date and links to it. Check facts against the source before
// publishing, and retire stories as they age. No prices (same rule as offers.ts).

export type Topic = 'seo' | 'design' | 'automation';

/** A string is a paragraph; a string[] is a bulleted list. */
export type Block = string | string[];

export interface Section {
  h?: string;
  blocks: Block[];
}

export interface Article {
  id: string;
  kind: 'news' | 'note';
  topic: Topic;
  title: string;
  /** Standfirst under the headline. */
  deck: string;
  /** One or two sentences for the wire list. */
  brief: string;
  /** Display date. Notes use a month until they get a publish date. */
  date: string;
  minutes: number;
  source?: string;
  /** Short credit for the wire list. */
  sourceShort?: string;
  sourceTitle?: string;
  sourceUrl?: string;
  /** The opening two paragraphs, shown on the front page and again in the article. */
  lede: string[];
  sections: Section[];
  /** "The Made by Marq take", set as a pull-quote. */
  take?: string;
  cta: { line: string; label: string; href: string };
}

export const TOPIC_LABEL: Record<Topic, string> = {
  seo: 'Local Search',
  design: 'Design',
  automation: 'Automation',
};

export const AUTHOR = 'Cristopher Marquez';

const QUIZ = { line: 'Not sure where your own site stands? The bottleneck check takes about a minute.', label: 'Find your bottleneck', href: '#/quiz' };
const SERVICES = { line: 'If you want a second pair of eyes on your site or your follow-up, that is what I do.', label: 'See how I work', href: '#/services' };

export const ARTICLES: Article[] = [
  {
    id: 'ai-clicks-go-to-websites',
    kind: 'news',
    topic: 'seo',
    title: 'Google’s AI answers now send about 1 in 6 clicks to local business sites, and 9 in 10 land on the website',
    deck: 'Localo tracked 89,199 clicks from AI Overviews and AI Mode to local business websites. The click goes to the site, not the listing.',
    brief: 'Localo’s data says AI answers are a growing share of local clicks, and almost all of them land on the business’s own website.',
    date: 'Dec 3, 2026',
    minutes: 4,
    source: 'Localo',
    sourceShort: 'Localo',
    sourceTitle: '9 in 10 Clicks From Google AI Reach Local Businesses via the Website',
    sourceUrl: 'https://localo.com/blog/local-businesses-google-ai-answers-clicks-study',
    lede: [
      'Localo, a local SEO software company, published a study on December 3 that follows 89,199 clicks from Google’s AI Overviews and AI Mode to local business websites between May 18 and November 30, 2026. The trend is the headline. In the week of May 18, AI answers made up 4.8% of the Google Search clicks reaching the sites in the sample. By the week of November 23, that share was 16.1%, close to one click in six.',
      'The second number matters more if you own a small business. Of those AI clicks, 89.9% went to a page on the business’s own website. Only 10.1% went to the website link inside the Google Business Profile. Phones accounted for about four in five of the clicks, at 79.9%.',
    ],
    sections: [
      {
        h: 'What the study does and doesn’t show',
        blocks: [
          'Every site in the sample runs on Localo’s platform, so this is a read on those businesses, not on local search as a whole. It counts clicks. It says nothing about how many of those visitors called, booked or bought, and nothing about the people who saw an AI answer and never clicked.',
          'Treat it as direction rather than a benchmark. The direction is clear enough: more people are meeting local businesses through an AI-written answer, and they still end up on a website.',
        ],
      },
      {
        h: 'Why the website is the page that matters',
        blocks: [
          'If Google’s AI names your business, the next move for most people is to open your site and decide. They are usually on a phone, and they arrive from an answer that already described you in a sentence or two. Your page has to pick up from there: what you do, where you do it and how to reach you, without any hunting.',
          'A homepage that tries to say everything, or a service that has no page of its own, sends the visitor back to the answer to tap the next name on the list.',
        ],
      },
      {
        h: 'What I’d check this week',
        blocks: [
          [
            'Open your site on your phone, on cellular rather than wifi. Count how long it takes to understand what the business does and to tap the phone number.',
            'Make sure each main service has its own page that says plainly what it is, who it’s for and where you work.',
            'Check where the website link on your Google Business Profile points. If it lands on a generic homepage, point it at the page that best matches what people search for.',
          ],
        ],
      },
    ],
    take: 'The AI answer makes the introduction. Your website has to hold up its end of the conversation.',
    cta: SERVICES,
  },
  {
    id: 'maps-vs-ai-mode',
    kind: 'news',
    topic: 'seo',
    title: 'Ranking on Google Maps doesn’t guarantee a mention in AI Mode',
    deck: 'A BrightLocal study of more than 200,000 local searches found Maps named tracked businesses about twice as often as AI Mode did.',
    brief: 'Maps named the tracked businesses in 66% of searches; AI Mode named them in 32%, and returned about 3.5 businesses per prompt.',
    date: 'Dec 11, 2026',
    minutes: 4,
    source: 'TechCabal, citing BrightLocal',
    sourceShort: 'TechCabal',
    sourceTitle: 'Getting found on Google is no longer enough for businesses',
    sourceUrl: 'https://techcabal.com/2026/12/11/found-on-google-is-not-enough-for/',
    lede: [
      'Being visible on Google Maps and being named by Google’s AI Mode are turning out to be two different things. BrightLocal’s September 2026 study, which TechCabal wrote up on December 11, looked at more than 200,000 local searches across 1,300 business locations. Google Maps mentioned the businesses being tracked in 66% of searches. AI Mode mentioned them in 32%.',
      'AI Mode also hands back fewer options. It returned an average of 3.5 businesses per local prompt, so a search that used to produce a map full of pins now often produces a short list. And the questions are longer: Google’s own US research from May 2026 found that AI Mode queries run about three times the length of traditional searches.',
    ],
    sections: [
      {
        h: 'Fewer names, longer questions',
        blocks: [
          'Think about the difference between typing “dentist Draper” and asking for a dentist near Draper that takes kids and has Saturday hours. The second question has a lot more in it, and the answer has to come from whatever Google can confirm about each business, whether that is the profile, the reviews or the website.',
          'Google hasn’t published how AI Mode picks which businesses to name, so what follows is my read, not a rule. A business with a thin profile and a one-page site gives it little to work with. A business whose pages and reviews answer specific questions gives it more.',
        ],
      },
      {
        h: 'Where this leaves a small business',
        blocks: [
          'Don’t pick one channel and drop the other. Maps is still the bigger of the two in this study. The practical move is to make the same clear statement in every place Google reads:',
          [
            'A complete Business Profile, with the right categories, hours, services and recent photos.',
            'Reviews that mention the specific things you do, in your customers’ own words.',
            'Website pages for each service and area, written to answer the questions people actually ask you.',
          ],
          'The study measured mentions of a set of tracked businesses, not calls or customers, so it can’t tell you what a mention is worth. It does show that a strong Maps position is no longer the whole job.',
        ],
      },
    ],
    take: 'Maps is a list you can climb. AI Mode is a short answer you have to earn.',
    cta: QUIZ,
  },
  {
    id: 'gbp-booking-controls',
    kind: 'news',
    topic: 'automation',
    title: 'Google now lets businesses switch off booking partners on their own profile',
    deck: 'A small change in Google’s December Small Business Bulletin gives owners a say over who gets the booking button on their listing.',
    brief: 'Owners can manage and opt out of specific booking providers from the Business Profile dashboard. Know where the button sends people first.',
    date: 'Dec 7, 2026',
    minutes: 3,
    source: 'PPC Land, on Google’s Small Business Bulletin',
    sourceShort: 'PPC Land',
    sourceTitle: 'Google hands local businesses the off switch for their booking partners',
    sourceUrl: 'https://ppc.land/google-hands-local-businesses-the-off-switch-for-their-booking-partners/',
    lede: [
      'Google’s December Small Business Bulletin includes a change that is easy to skim past: owners can now manage, and opt out of, the booking and reservation providers connected to their Google Business Profile, straight from the dashboard. PPC Land reported it on December 7, and Search Engine Roundtable covered it on November 23. Before this, taking a platform’s button off your listing generally meant asking that platform to disconnect its feed.',
      'The same bulletin adds Facebook Messenger as a chat option alongside WhatsApp and text, and shows a restaurant’s own logo on its ordering links.',
    ],
    sections: [
      {
        h: 'Why one button matters',
        blocks: [
          'The button on a listing decides where the customer goes next. If it opens a third-party marketplace, that company usually holds the booking, the customer’s details and the follow-up. For some businesses that is a fair trade, since marketplaces bring traffic. It should be your decision, and this change moves it closer to being one.',
        ],
      },
      {
        h: 'What to do with it',
        blocks: [
          'Look at your listing the way a customer would, on a phone, and tap every button. Note where each one lands.',
          'If you have your own booking page, make sure it confirms right away, sends a reminder and works with one thumb before you point the listing at it. Switching off a partner before you have somewhere better to send people only removes a button.',
        ],
      },
    ],
    take: 'Turn a booking button off only when something better is waiting behind the next one.',
    cta: SERVICES,
  },
  {
    id: 'december-core-update',
    kind: 'news',
    topic: 'seo',
    title: 'Google has preannounced a December 2026 core update',
    deck: 'Google says it applies to all locations and languages and will roll out in December.',
    brief: 'Preannounced Nov 24, still upcoming as of Dec 12. Core updates move rankings for a couple of weeks; there is rarely one thing to fix.',
    date: 'Nov 24, 2026',
    minutes: 3,
    source: 'Google Search Status Dashboard',
    sourceShort: 'Google Search Status',
    sourceTitle: 'December 2026 core update',
    sourceUrl: 'https://status.search.google.com/incidents/AXrqxXXdtSjj3672ux7X',
    lede: [
      'On November 24, Google listed a December 2026 core update on its Search Status Dashboard before it had started. The entry says the update focuses on how Google’s systems understand and rank relevant content, including for longer and more complex questions, and on personalized results for people who have personalization turned on.',
      'It applies to all locations and languages and is scheduled for December. As of December 12, the dashboard still listed it as upcoming.',
    ],
    sections: [
      {
        h: 'What a core update is',
        blocks: [
          'Core updates are broad changes to how Google ranks pages, as opposed to a fix aimed at one specific tactic. Google’s published guidance on past core updates has been consistent: a drop isn’t a penalty, and there is usually no single thing to repair. Rankings can keep moving for a couple of weeks while an update rolls out.',
        ],
      },
      {
        h: 'What to do before it lands',
        blocks: [
          [
            'Write down where you stand today: your top pages, the searches that bring calls, and your traffic. You will want something to compare against.',
            'If your site is one page and a phone number, use the weeks before the update to add real pages for your main services, written around the questions customers ask you every week.',
            'Then wait. Judging a result a few days into a rollout usually tells you less than you think.',
          ],
        ],
      },
    ],
    take: 'You can’t plan around Google’s calendar. You can make your site the clearest answer in your area.',
    cta: QUIZ,
  },
  {
    id: 'first-five-seconds',
    kind: 'note',
    topic: 'design',
    title: 'The first five seconds on your website',
    deck: 'Five is a figure of speech, not a study. The point is that visitors form an opinion before they read a paragraph.',
    brief: '',
    date: 'Dec 2026',
    minutes: 4,
    lede: [
      'Nobody has pinned the number of seconds down exactly, and it doesn’t matter. What matters is that a visitor from a search result or a text message looks at your page for a moment and makes a call: stay, or go back. They make it on a handful of quick impressions, mostly before reading anything.',
      'After building and fixing small business sites, I’d sort those impressions into three: is it clear, can I trust it, and is it easy.',
    ],
    sections: [
      {
        h: 'Clear',
        blocks: [
          'In the first glance people want three answers: what is this, is it for me, and what do I do next. A clever headline that doesn’t say what you sell loses to a plain one. “Roof repair and replacement in Salt Lake County” beats a line about quality and care every time.',
        ],
      },
      {
        h: 'Trustworthy',
        blocks: [
          'Trust comes from small, concrete things: photos of real work and real people, a few reviews close to the button, a phone number and a location you can see, and a page that looks like someone maintains it. Stock photos and a copyright year from three years ago say the opposite without a word.',
        ],
      },
      {
        h: 'Easy',
        blocks: [
          'Most local visits come from phones. A page that jumps around while it loads, hides the phone number in a menu, or needs pinching and zooming feels like a business that will be hard to deal with.',
        ],
      },
      {
        h: 'A test you can run today',
        blocks: [
          'Show your homepage to someone who doesn’t know your business for five seconds, then take it away. Ask what you sell, who it’s for and what they’d do next. If they can’t say, a stranger can’t either, and you have your list of fixes.',
        ],
      },
    ],
    cta: QUIZ,
  },
  {
    id: 'maps-beats-word-of-mouth',
    kind: 'note',
    topic: 'seo',
    title: 'Word of mouth gets you introduced. Google Maps gets you found.',
    deck: 'Referrals are the best customers you’ll get. They also only reach people who already know someone who knows you.',
    brief: '',
    date: 'Dec 2026',
    minutes: 5,
    lede: [
      'Plenty of good local businesses have never needed to advertise, because the work gets talked about. That is worth protecting. It also has a ceiling: word of mouth only travels through people who already know you or know someone who does.',
      'A local search reaches the other group, strangers who need what you sell this week and haven’t picked anyone yet. Showing up there is a separate job from doing good work.',
    ],
    sections: [
      {
        h: 'How Google decides who to show',
        blocks: [
          'Google says local results come down to three things: relevance, meaning how well your profile matches the search; distance, meaning how far you are from the person searching; and prominence, meaning how well known you are, including reviews and what the rest of the web says about you. You can’t change distance, but you can work on the other two.',
        ],
      },
      {
        h: 'The setup that does most of the work',
        blocks: [
          [
            'A complete Google Business Profile: the right main category, accurate hours, your service areas, and real photos.',
            'A steady trickle of reviews, and a reply to each one. Steady beats a burst.',
            'Your name, address and phone number written the same way everywhere they appear.',
            'A page on your website for each service and area you cover, rather than one page that lists everything.',
          ],
          'Most of this is setup done once and kept current, which is within reach of a small team.',
        ],
      },
      {
        h: 'It helps your referrals too',
        blocks: [
          'When someone recommends you, the person hearing it often searches your name before calling. What they find there either confirms the recommendation or quietly undoes it. A complete profile and a clear site make your best source of customers convert better.',
        ],
      },
    ],
    cta: SERVICES,
  },
  {
    id: 'leads-go-cold',
    kind: 'note',
    topic: 'automation',
    title: 'Leads go cold while you’re on the job',
    deck: 'Most small businesses don’t have a lead problem. They have a follow-up problem, and part of it fixes itself with a few hours of setup.',
    brief: '',
    date: 'Dec 2026',
    minutes: 4,
    lede: [
      'Someone fills in your form at lunchtime. You’re on a roof, under a sink or with a client, and you see it that evening. By then they have probably contacted two other businesses, and one of them replied within the hour.',
      'You’ll see statistics about exactly how fast leads fade. I’m not quoting one, because the number depends on the trade and the season. The pattern is obvious from the customer’s side: whoever answers first with something useful has an advantage, whether or not they’re the best.',
    ],
    sections: [
      {
        h: 'The reply that goes out on its own',
        blocks: [
          'An automatic reply doesn’t have to read like a robot wrote it. Three lines do the job: confirm you got the message, say when they’ll hear from you, and offer one easy next step, such as a booking link or a time to call. That alone changes how the wait feels.',
        ],
      },
      {
        h: 'Make sure nothing slips',
        blocks: [
          [
            'Every enquiry, from the form, the phone and the Google listing, lands in one place.',
            'If nobody has replied after a set time, you get a reminder.',
            'If a customer goes quiet after a quote, a short, friendly follow-up goes out a few days later.',
          ],
          'None of that needs a big system. A form, a shared inbox or simple sheet, and a few automations will cover it.',
        ],
      },
    ],
    cta: QUIZ,
  },
];

export const NEWS = ARTICLES.filter((a) => a.kind === 'news');
export const NOTES = ARTICLES.filter((a) => a.kind === 'note');

export function findArticle(id: string): Article | undefined {
  return ARTICLES.find((a) => a.id === id);
}
