#!/usr/bin/env python3
"""Bounded regional extract of Overture Places for LIE discovery.

Reads the public Overture release on S3 anonymously (no key, no cost to the
caller beyond bandwidth), keeps only places inside a bounding box whose
category matches the requested trades, and writes NDJSON. Put the file in
the directory named by LIE_EXTRACT_DIR (default ops/lie-data); the Find Leads
screen lists it and a run reads it directly, resuming by line offset.

Every record keeps its Overture id, release, per-property source datasets,
licenses and update times, so attribution and source dates travel with it.

Usage:
  pip install pyarrow
  python scripts/lie/overture_extract.py --release 2026-11-18.0 \
      --bbox -112.26,40.41,-111.55,40.92 --region "Salt Lake County, UT" \
      --out lie-slc.ndjson [--max 10000] [--categories plumber,hvac_services]

Nothing here contacts a business. Website checks happen later, in the app,
under the run's page and time ceilings.
"""
import argparse, json, sys, time
import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as fs

# Overture taxonomy keys for the trades in the LIE field guide. A place
# matches if its primary category or any alternate is listed.
DEFAULT_CATEGORIES = {
    'plumbing': ['plumber', 'plumbing', 'water_heater_installation_repair', 'septic_services', 'sewer_services'],
    'hvac': ['hvac_services', 'heating_and_air_conditioning', 'air_duct_cleaning_service'],
    'roofing': ['roofing', 'gutter_service', 'siding'],
    'auto_repair': ['automotive_repair', 'auto_body_shop', 'transmission_repair', 'diesel_repair', 'auto_glass_service', 'car_dealer_repair'],
    'garage_door': ['garage_door_service'],
    'electrical': ['electrician'],
    'landscaping': ['landscaping', 'lawn_service', 'irrigation', 'tree_services', 'snow_removal_service'],
    'hauling': ['junk_removal_and_hauling', 'dumpster_rental', 'movers', 'piano_mover'],
    'upholstery': ['upholstery_cleaning', 'furniture_reupholstery', 'upholstery'],
    'cleaning': ['commercial_cleaning', 'janitorial_service', 'carpet_cleaning'],
    'pest_control': ['pest_control_service'],
    'restoration': ['water_damage_restoration', 'damage_restoration', 'fire_and_water_damage_restoration'],
    'contractor': ['contractor', 'general_contractor', 'remodeling', 'home_improvement', 'concrete_contractor', 'fence_contractor', 'deck_builder'],
    'locksmith': ['locksmith', 'keys_and_locksmiths'],
}

# Overture's coarse `basic_category`, used only when no fine taxonomy key
# above matched. Keeps service businesses the fine map misses.
COARSE = {
    'home_service': 'home_services', 'building_or_construction_service': 'contractor',
    'automotive_service': 'auto_repair', 'vehicle_service': 'auto_repair',
    'b2b_industrial_and_machine_service': 'equipment_service', 'housing_or_property_service': 'home_services',
    'b2b_transportation_and_storage_service': 'hauling', 'rental_service': 'rental',
    'event_or_party_service': 'events', 'personal_or_beauty_service': 'personal_care',
}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--release', required=True)
    ap.add_argument('--bbox', required=True, help='xmin,ymin,xmax,ymax')
    ap.add_argument('--region', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--max', type=int, default=30000)
    ap.add_argument('--categories', default='')
    a = ap.parse_args()
    xmin, ymin, xmax, ymax = (float(v) for v in a.bbox.split(','))
    wanted = {}
    for industry, keys in DEFAULT_CATEGORIES.items():
        for k in keys:
            wanted[k] = industry
    if a.categories:
        keep = set(a.categories.split(','))
        wanted = {k: v for k, v in wanted.items() if k in keep or v in keep}
    s3 = fs.S3FileSystem(anonymous=True, region='us-west-2')
    path = f'overturemaps-us-west-2/release/{a.release}/theme=places/type=place/'
    d = ds.dataset(path, filesystem=s3, format='parquet')
    f = ((pc.field('bbox', 'xmin') >= xmin) & (pc.field('bbox', 'xmax') <= xmax)
         & (pc.field('bbox', 'ymin') >= ymin) & (pc.field('bbox', 'ymax') <= ymax))
    cols = ['id', 'names', 'confidence', 'websites', 'phones', 'socials', 'addresses', 'sources', 'operating_status', 'basic_category', 'taxonomy', 'bbox', 'brand']
    t0 = time.time()
    scanned = kept = 0
    with open(a.out, 'w') as out:
        for batch in d.to_batches(columns=cols, filter=f, batch_size=20000):
            for r in batch.to_pylist():
                scanned += 1
                tax = r.get('taxonomy') or {}
                cats = [c for c in [tax.get('primary'), r.get('basic_category')] + list(tax.get('alternates') or []) if c]
                industry = next((wanted[c] for c in cats if c in wanted), None)
                if not industry and not a.categories:
                    industry = COARSE.get(r.get('basic_category'))
                if not industry:
                    continue
                addr = (r.get('addresses') or [{}])[0] or {}
                brand = ((r.get('brand') or {}).get('names') or {}).get('primary')
                rec = {
                    'source': 'overture', 'release': a.release, 'source_id': r['id'], 'region': a.region,
                    'name': ((r.get('names') or {}).get('primary') or '').strip(),
                    'industry': industry, 'categories': cats[:6], 'confidence': r.get('confidence'),
                    'operating_status': r.get('operating_status'), 'brand': brand,
                    'websites': r.get('websites') or [], 'phones': r.get('phones') or [], 'socials': r.get('socials') or [],
                    'address': {k: addr.get(k) for k in ('freeform', 'locality', 'postcode', 'region', 'country')},
                    'lon': (r['bbox']['xmin'] + r['bbox']['xmax']) / 2, 'lat': (r['bbox']['ymin'] + r['bbox']['ymax']) / 2,
                    'attribution': [{'dataset': s.get('dataset'), 'license': s.get('license'), 'property': s.get('property'), 'update_time': s.get('update_time')} for s in (r.get('sources') or [])],
                }
                if not rec['name']:
                    continue
                out.write(json.dumps(rec) + '\n')
                kept += 1
                if kept >= a.max:
                    break
            if kept >= a.max:
                break
    print(json.dumps({'release': a.release, 'region': a.region, 'bbox': [xmin, ymin, xmax, ymax], 'scanned_in_bbox': scanned, 'kept': kept, 'seconds': round(time.time() - t0, 1)}), file=sys.stderr)

if __name__ == '__main__':
    main()
