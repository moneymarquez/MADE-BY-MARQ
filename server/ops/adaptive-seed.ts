import type { AdaptiveQuestion, AppliesWhen, ModuleKind } from './adaptive';

// The system's own generic question modules (DEV-126; spec 12 §2). They are
// written for any lawful business: no industry list, no prices, no client
// names. They are seeded into each organization as DRAFT version 1 (the
// brief says modules are owner-approved before they are used, and names no
// exception for the seed), so nothing here is asked until the owner approves
// each module in the approval queue.

export interface SeedModule { key: string; kind: ModuleKind; title: string; appliesWhen: AppliesWhen; questions: AdaptiveQuestion[] }

const yes = { key: 'has_customers', eq: 'yes' };

const CORE: SeedModule = {
  key: 'core',
  kind: 'core',
  title: 'About the business',
  appliesWhen: {},
  questions: [
    { key: 'owner_roles', section: 'Ownership', label: 'Who owns the business, and who makes the final decisions?', type: 'long_text', required: true, maps_to: 'identity_ownership' },
    { key: 'legal_structure', section: 'Ownership', label: 'How is the business set up legally?', type: 'choice', options: ['Not formed yet', 'Sole proprietor', 'LLC', 'Corporation', 'Partnership', 'Nonprofit organization', 'Other', 'Not sure'], required: true, maps_to: 'identity_ownership' },
    { key: 'offer_summary', section: 'What you offer', label: 'What do you sell or provide (or plan to), and to whom?', type: 'long_text', required: true, maps_to: 'products_services' },
    { key: 'ideal_customer', section: 'Customers', label: 'Describe the customers (or people served) you most want more of.', type: 'long_text', required: true, maps_to: 'target_customers' },
    { key: 'demand_evidence', section: 'Customers', label: 'What tells you people want this?', help: 'Choose all that apply.', type: 'multi', options: ['Paying customers already', 'A waitlist or pre-orders', 'Inquiries or requests', 'Conversations with potential customers', 'Research only', 'None yet'], exclusive: ['None yet'], required: true, maps_to: 'market_demand' },
    { key: 'alternatives', section: 'Customers', label: 'What do customers use or do today instead of you?', type: 'long_text', maps_to: 'competition' },
    { key: 'brand_assets', section: 'Brand and online presence', label: 'Which brand pieces do you have?', type: 'multi', options: ['Name', 'Logo', 'Colors and fonts', 'Written brand guidelines', 'None yet'], exclusive: ['None yet'], maps_to: 'branding' },
    { key: 'has_website', section: 'Brand and online presence', label: 'Do you have a website?', type: 'yes_no', required: true, maps_to: 'web_presence' },
    { key: 'website_url', section: 'Brand and online presence', label: 'Website address', type: 'text', showIf: { key: 'has_website', eq: 'yes' }, requiredIf: { key: 'has_website', eq: 'yes' }, maps_to: 'web_presence' },
    { key: 'search_listing', section: 'Brand and online presence', label: 'Can people find you on search engines and maps?', type: 'choice', options: ['Yes, claimed and up to date', 'Yes, but not managed', 'No', 'Not relevant to us', 'Not sure'], maps_to: 'search' },
    { key: 'social_channels', section: 'Brand and online presence', label: 'Which social channels do you use for the business?', type: 'multi', options: ['Instagram', 'Facebook', 'LinkedIn', 'TikTok', 'YouTube', 'Other', 'None'], exclusive: ['None'], maps_to: 'social' },
    { key: 'paid_ads', section: 'Getting customers', label: 'Do you pay for advertising today?', type: 'yes_no', maps_to: 'advertising' },
    { key: 'ad_spend_monthly', section: 'Getting customers', label: 'About how much do you spend on advertising per month?', type: 'money', showIf: { key: 'paid_ads', eq: 'yes' }, requiredIf: { key: 'paid_ads', eq: 'yes' }, maps_to: 'advertising' },
    { key: 'lead_sources', section: 'Getting customers', label: 'Where do new customers (or supporters) come from today, or where do you expect them to come from?', type: 'long_text', required: true, maps_to: 'lead_generation' },
    { key: 'has_customers', section: 'Sales', label: 'Have you made a sale (or served anyone) yet?', type: 'yes_no', required: true, maps_to: 'sales_conversion' },
    { key: 'sales_process', section: 'Sales', label: 'What happens between a first inquiry and a sale?', type: 'long_text', showIf: yes, requiredIf: yes, maps_to: 'sales_conversion' },
    { key: 'repeat_customers', section: 'Sales', label: 'Do customers come back or buy again?', type: 'choice', options: ['Most come back', 'Some come back', 'Few come back', 'One-time by nature', 'Too early to know'], showIf: yes, requiredIf: yes, maps_to: 'retention' },
    { key: 'reviews', section: 'Sales', label: 'What do reviews or word of mouth say about you?', type: 'choice', options: ['Mostly positive', 'Mixed', 'Few or none yet', 'Not sure'], maps_to: 'reputation' },
    { key: 'pricing_method', section: 'Money', label: 'How do you set your prices (or plan to)?', type: 'long_text', maps_to: 'pricing_profitability' },
    { key: 'monthly_revenue', section: 'Money', label: 'Roughly, what is your average monthly revenue?', help: 'Optional. An estimate is fine.', type: 'money', showIf: yes, maps_to: 'pricing_profitability' },
    { key: 'payment_methods', section: 'Money', label: 'How do customers pay you?', type: 'multi', options: ['Card', 'Bank transfer', 'Cash', 'Check', 'Invoices', 'Online checkout', 'Donations', 'Not taking payments yet'], exclusive: ['Not taking payments yet'], maps_to: 'payments_billing' },
    { key: 'delivery_steps', section: 'Operations', label: 'How do you deliver what you sell, step by step?', type: 'long_text', maps_to: 'fulfillment_ops' },
    { key: 'team_size', section: 'Operations', label: 'How many people work in the business, including you?', type: 'number', required: true, maps_to: 'staffing_training' },
    { key: 'training', section: 'Operations', label: 'How do new people learn the work?', type: 'choice', options: ['Written procedures', 'Shadowing only', 'No formal training', 'Just me for now'], maps_to: 'staffing_training' },
    { key: 'tools', section: 'Operations', label: 'Which software or tools do you use to run the business?', type: 'long_text', maps_to: 'software' },
    { key: 'repetitive_tasks', section: 'Operations', label: 'Which tasks repeat every week and take the most time?', type: 'long_text', maps_to: 'automation_readiness' },
    { key: 'licenses', section: 'Rules and limits', label: 'Does the business need licenses, permits, certifications or insurance?', type: 'choice', options: ['Yes, and they are current', 'Yes, but I am not sure they are current', 'None needed that I know of', 'Not sure'], required: true, maps_to: 'legal_industry_constraints' },
    { key: 'regulated_details', section: 'Rules and limits', label: 'Which ones, and who issues them?', type: 'long_text', showIf: { key: 'licenses', in: ['Yes, and they are current', 'Yes, but I am not sure they are current'] }, maps_to: 'legal_industry_constraints' },
    { key: 'capacity_state', section: 'Rules and limits', label: 'How much more work could you take on today?', type: 'choice', options: ['A lot more', 'A little more', 'We are at capacity', 'We are over capacity', 'Not operating yet'], required: true, maps_to: 'capacity' },
    { key: 'goals_12m', section: 'Goals', label: 'What would success look like 12 months from now?', type: 'long_text', required: true, maps_to: 'goals_opportunities' },
    { key: 'biggest_obstacle', section: 'Goals', label: 'What is the biggest thing in the way?', type: 'long_text', maps_to: 'goals_opportunities' },
  ],
};

/** Added whenever no playbook matches: the "unknown industry" block. */
const MONEY: SeedModule = {
  key: 'how-you-make-money',
  kind: 'core',
  title: 'How your business makes money',
  appliesWhen: { when_no_playbook: true },
  questions: [
    { key: 'revenue_streams', label: 'Tell us how your business makes (or will make) money: who pays, for what, and how often.', type: 'long_text', required: true, maps_to: 'pricing_profitability' },
    { key: 'typical_sale', label: 'What is a typical sale, gift or contract worth?', help: 'An estimate is fine.', type: 'money', maps_to: 'pricing_profitability' },
    { key: 'cost_drivers', label: 'What are your biggest costs?', type: 'long_text', maps_to: 'pricing_profitability' },
    { key: 'industry_rules', label: 'Are there rules, inspections or certifications specific to your kind of business that we should know about?', type: 'long_text', maps_to: 'legal_industry_constraints' },
    { key: 'industry_terms', label: 'Which words or steps would an outsider need explained to understand your work?', type: 'long_text', maps_to: 'products_services' },
  ],
};

const situation = (s: string, title: string, questions: AdaptiveQuestion[]): SeedModule => ({ key: `situation-${s.replace(/_/g, '-')}`, kind: 'situation', title, appliesWhen: { situations: [s] }, questions });
const model = (tag: string, title: string, questions: AdaptiveQuestion[]): SeedModule => ({ key: `model-${tag}`, kind: 'business_model', title, appliesWhen: { business_model_tags: [tag] }, questions });

const SITUATION_MODULES: SeedModule[] = [
  situation('idea', 'Starting from an idea', [
    { key: 'idea_stage', label: 'Where is the idea today?', type: 'choice', options: ['Just an idea', 'Researching', 'Building or testing', 'Ready to launch'], required: true, maps_to: 'goals_opportunities' },
    { key: 'validation_plan', label: 'How will you test that people will pay (or take part)?', type: 'long_text', maps_to: 'market_demand' },
    { key: 'startup_budget', label: 'How much can you invest to get started?', help: 'Optional.', type: 'money', maps_to: 'pricing_profitability' },
    { key: 'target_launch', label: 'When would you like to launch?', type: 'date', maps_to: 'capacity' },
  ]),
  situation('early_launch', 'Recently launched', [
    { key: 'launched_on', label: 'When did you start selling?', type: 'date', maps_to: 'sales_conversion' },
    { key: 'first_customers', label: 'How many customers have you served so far?', type: 'number', maps_to: 'sales_conversion' },
    { key: 'early_feedback', label: 'What have early customers said?', type: 'long_text', maps_to: 'reputation' },
  ]),
  situation('struggling', 'Going through a hard stretch', [
    { key: 'struggle_areas', label: 'Where does it hurt most?', type: 'multi', options: ['Not enough customers', 'Customers do not buy', 'Prices or margins too low', 'Cash flow', 'Quality or delivery', 'Team', 'Other'], required: true, maps_to: 'goals_opportunities' },
    { key: 'cash_runway', label: 'How long can the business keep going at the current pace?', type: 'choice', options: ['Less than 1 month', '1 to 3 months', '3 to 6 months', 'More than 6 months', 'Not sure'], maps_to: 'pricing_profitability' },
    { key: 'already_tried', label: 'What have you already tried, and what happened?', type: 'long_text', maps_to: 'goals_opportunities' },
  ]),
  situation('healthy_growth', 'Growing steadily', [
    { key: 'growth_rate', label: 'About how much did revenue grow over the last 12 months?', type: 'percent', maps_to: 'market_demand' },
    { key: 'growth_limiter', label: 'What would stop you from growing faster?', type: 'long_text', maps_to: 'capacity' },
  ]),
  situation('overwhelmed', 'Too much to handle', [
    { key: 'owner_hours', label: 'How many hours a week do you work in the business?', type: 'number', maps_to: 'staffing_training' },
    { key: 'time_sinks', label: 'Which tasks eat most of your time?', type: 'long_text', required: true, maps_to: 'automation_readiness' },
    { key: 'delegation', label: 'Is there anyone you could hand work to today?', type: 'choice', options: ['Yes, and they are trained', 'Yes, but they need training', 'No one yet'], maps_to: 'staffing_training' },
  ]),
  situation('expansion', 'Planning to expand', [
    { key: 'expansion_type', label: 'What kind of expansion?', type: 'multi', options: ['New location', 'New region', 'New product or service', 'New customer group', 'Franchise or licensing', 'Online sales'], required: true, maps_to: 'goals_opportunities' },
    { key: 'expansion_funding', label: 'How will the expansion be paid for?', type: 'choice', options: ['From profits', 'A loan', 'Investors', 'Grants', 'Not decided'], maps_to: 'pricing_profitability' },
    { key: 'expansion_rules', label: 'Does the expansion bring new permits, licenses or rules?', type: 'choice', options: ['Yes', 'No', 'Not sure'], maps_to: 'legal_industry_constraints' },
  ]),
];

const MODEL_MODULES: SeedModule[] = [
  model('service', 'Service businesses', [
    { key: 'booking_method', label: 'How do customers book or start working with you?', type: 'long_text', maps_to: 'sales_conversion' },
    { key: 'utilization', label: 'About what share of your available hours is booked?', type: 'percent', showIf: yes, maps_to: 'capacity' },
  ]),
  model('product', 'Product and retail businesses', [
    { key: 'sales_channels', label: 'Where are your products sold?', type: 'multi', options: ['Own store', 'Own website', 'Online marketplaces', 'Wholesale', 'Markets or events', 'Other'], maps_to: 'lead_generation' },
    { key: 'inventory_method', label: 'How do you track stock?', type: 'choice', options: ['Software', 'Spreadsheet', 'By hand', 'Made to order', 'Not yet'], maps_to: 'fulfillment_ops' },
    { key: 'gross_margin', label: 'About what share of each sale is left after the cost of the product?', type: 'percent', maps_to: 'pricing_profitability' },
  ]),
  model('subscription', 'Subscription and membership businesses', [
    { key: 'billing_cycle', label: 'How often are customers billed?', type: 'choice', options: ['Monthly', 'Yearly', 'Both', 'Not decided'], maps_to: 'payments_billing' },
    { key: 'churn', label: 'About what share of subscribers cancel each month?', type: 'percent', showIf: yes, maps_to: 'retention' },
    { key: 'trial_offer', label: 'Do you offer a free trial or a first month at a lower price?', type: 'yes_no', maps_to: 'sales_conversion' },
  ]),
  model('marketplace', 'Marketplaces and platforms', [
    { key: 'marketplace_sides', label: 'Who are the sides you connect, and which side is harder to attract?', type: 'long_text', required: true, maps_to: 'target_customers' },
    { key: 'take_rate', label: 'What share of each transaction do you keep?', type: 'percent', maps_to: 'pricing_profitability' },
    { key: 'trust_safety', label: 'How do you build trust between the sides (reviews, checks, guarantees)?', type: 'long_text', maps_to: 'reputation' },
  ]),
  model('b2b', 'Selling to other businesses', [
    { key: 'buyer_roles', label: 'At a customer, who decides, who uses, and who pays?', type: 'long_text', maps_to: 'sales_conversion' },
    { key: 'sales_cycle', label: 'How long does a deal usually take?', type: 'choice', options: ['Days', 'Weeks', 'Months', 'Longer', 'Not known yet'], maps_to: 'sales_conversion' },
    { key: 'contracts', label: 'Do you use written contracts with customers?', type: 'yes_no', maps_to: 'legal_industry_constraints' },
  ]),
  model('nonprofit', 'Nonprofits and community organizations', [
    { key: 'people_served', label: 'Who does the organization serve, and how many people in a typical month?', type: 'long_text', required: true, maps_to: 'target_customers' },
    { key: 'funding_mix', label: 'Where does the funding come from?', type: 'multi', options: ['Individual donations', 'Grants', 'Government contracts', 'Earned revenue', 'Events', 'Sponsors', 'Not funded yet'], exclusive: ['Not funded yet'], required: true, maps_to: 'pricing_profitability' },
    { key: 'volunteers', label: 'How many volunteers help in a typical month?', type: 'number', maps_to: 'staffing_training' },
    { key: 'reporting_duties', label: 'What do you have to report, and to whom (funders, regulators)?', type: 'long_text', maps_to: 'legal_industry_constraints' },
  ]),
  model('local', 'Local and field-service businesses', [
    { key: 'service_area', label: 'Which area do you serve?', type: 'text', maps_to: 'target_customers' },
    { key: 'scheduling_dispatch', label: 'How are visits or jobs scheduled and assigned?', type: 'long_text', maps_to: 'fulfillment_ops' },
    { key: 'equipment', label: 'Which vehicles, equipment or premises does the work depend on?', type: 'long_text', maps_to: 'capacity' },
  ]),
  model('online', 'Online-only businesses', [
    { key: 'traffic_sources', label: 'Where do visitors to your site or app come from?', type: 'multi', options: ['Search', 'Social media', 'Paid ads', 'Email', 'Referrals', 'Marketplaces', 'Not yet'], exclusive: ['Not yet'], maps_to: 'search' },
    { key: 'checkout_platform', label: 'Which platform runs your site, app or checkout?', type: 'text', maps_to: 'software' },
  ]),
];

export const SYSTEM_MODULES: SeedModule[] = [CORE, MONEY, ...SITUATION_MODULES, ...MODEL_MODULES];
