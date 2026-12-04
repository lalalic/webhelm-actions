"""Generate the public, metadata-only Action index from platform manifests.
Development dependency: PyYAML. This never imports or executes an Action.
"""
import argparse
import json
from pathlib import Path
import re
import yaml

def catalog(root):
    platforms = {}
    for manifest in sorted(root.glob('*/manifest.yaml')):
        data = yaml.safe_load(manifest.read_text())
        slug = manifest.parent.name
        assert data['platform'] == slug
        actions = []
        for key, raw in data['actions'].items():
            entry = raw if isinstance(raw, dict) else {'path': raw}
            name = key.replace('_', '-')
            assert re.fullmatch(r'[a-z0-9][a-z0-9-]*', name)
            assert (manifest.parent / entry['path']).is_file()
            assert isinstance(entry.get('title'), str) and entry['title'].strip(), (slug, name, 'title')
            assert isinstance(entry.get('description'), str) and entry['description'].strip(), (slug, name, 'description')
            assert isinstance(entry.get('fields'), dict), (slug, name, 'fields')
            assert all(isinstance(v, dict) and isinstance(v.get('type'), str) and v.get('description') for v in entry['fields'].values()), (slug, name, 'field metadata')
            tags = entry.get('tags', data.get('tags', []))
            assert isinstance(tags, list) and len(tags) <= 3 and all(isinstance(t, str) and 0 < len(t) <= 80 for t in tags)
            credits = entry.get('credits', 0)
            assert type(credits) is int and 0 <= credits <= 100000
            preview = {'name': name, 'title': entry['title'], 'description': entry['description'], 'tags': tags, 'credits': credits, 'fields': entry['fields']}
            for k in ('media', 'notes'):
                if k in entry:
                    preview[k] = entry[k]
            actions.append(preview)
        assert len(set(a['name'] for a in actions)) == len(actions)
        platforms[slug] = {'title': data.get('display_name', slug), 'tags': data.get('tags', []), 'actions': actions}
    return {'schema': 1, 'platforms': platforms}

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    options = parser.parse_args()
    root = Path(__file__).resolve().parent
    target = root / '_catalog.json'
    generated = json.dumps(catalog(root), ensure_ascii=False, indent=2) + '\n'
    if options.check:
        if target.read_text() != generated:
            raise SystemExit('Catalog out of date: run python3 platforms/_generate_catalog.py')
    else:
        target.write_text(generated)
    print('Action catalog verified' if options.check else 'Action catalog regenerated')
