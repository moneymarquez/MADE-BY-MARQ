# Knowledge base (plain words; the JSON is authoritative)

## Qualification rubric (v1)

- A business qualifies with **three independent issues**. Issues are independent when they come from different recipes and different customer tasks.
- **Single-issue exception:** one finding of strength 5 or more, with a written rationale from a person.
- **Hold:** the identity is uncertain, the business may not be active, it is a corporate or franchise brand, or it is unclear which branch would buy.
- **Reject:** permanently closed, or suppressed.
- **Outages** (blocked page, robots denial, timeout, error, an expired certificate seen once) give *retry/unknown*, never a finding.
- An **empty website field** is not evidence of no website.
- **Reviews:** under 150 reviews is an opt-in experiment, off by default. A missing count is *unknown*.

## Detection recipes

`tap_to_call`, `mobile_viewport`, `form_setup_copy`, `after_hours_route`, `booking_link_broken`, `install_vs_repair`, `photo_estimate`, `emergency_not_explicit`, `hours_conflict`, `phone_conflict`, `credible_site`, `service_area`, `profile_match`, `proof_cadence`, `capacity_wording`.

Each recipe produces:
- the observed detail;
- an optional hypothesis, labelled as one;
- a discovery line for the call;
- the simple service that fixes it, with a technical scope;
- a strength.

## Offers

| Key | Opening | Notes |
|---|---|---|
| `website_booking_social` | $1,000 | Internal floor $500 (one page, existing booking link, one social profile). Never shown to customers. |
| `growth_launch` | $2,000 | Paid media and ongoing management quoted separately |
| `full_build` | $5,000 | Starting point; fixed proposal after scope |
| `custom` | set by caller | Price recorded on the attempt |

## Roadmap (6 steps)

The six steps are in the `roadmap` field of the package. The call screen shows them under the pitch.

## Can pay, trade tiers and the lead score (v2)

The rubric proves a business has a problem. These say whether it can afford to fix it, and put the best leads first.

- **Can pay** reads only the listed review count and rating, which come from Google Maps pulls. 30 or more reviews with 4.3 stars or better is "ok"; 75 or more is "strong"; fewer reviews or a lower rating is "thin". No listed count is "unknown" and scores in the middle. It is never treated as low.
- **Too new to judge.** In Free scrape, a business with a known review count under 5 is held. An owner exception with a rationale still qualifies it. Quick wins does not use this rule.
- **Trade tiers.** Tier 1 is high job value (roofing, HVAC, plumbing, contractors, restoration, electrical, garage doors). Tier 3 is low ticket or sole-proprietor work (personal care, detailing, photography, tattoo, pressure washing, handyman, upholstery, events). Everything else is tier 2.
- **Lead score.** 0 to 100: need (the three strongest verified issues) 40, can pay 35, trade tier 15, known owner contact 10. Pending approvals and the call queue show the highest score first. The score only orders leads. It does not qualify or reject one.

