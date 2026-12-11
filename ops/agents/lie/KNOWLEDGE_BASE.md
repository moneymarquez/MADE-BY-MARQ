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
