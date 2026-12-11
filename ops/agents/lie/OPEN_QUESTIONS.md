# Open questions

1. **Live web research** has not been verified against real business sites, because the build environment cannot reach them. Run the OT-LIE-02 pilot before relying on finding counts.
2. **Domain availability provider:** not chosen (OT-LIE-04). Until then, domain checks answer *unknown*.
3. **Census gazetteer import:** not wired (OT-LIE-03). The territory picker uses a seeded UT/FL county list plus the cities present in the extract.
4. **Review counts:** need an optional paid provider (Google Places or Apify Yelp). The review experiment stays off.
5. **JS-rendered sites:** no headless rendering in v1. Pages that need JavaScript usually give *unknown*.
6. **Call recording, dialer integration:** out of scope. Calls are placed manually from the `tel:` link.
