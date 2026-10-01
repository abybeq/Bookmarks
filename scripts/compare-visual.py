"""Compare generated paired PNGs; needs Pillow (bundled Codex Python supports it)."""
import json
from collections import defaultdict
from pathlib import Path
from PIL import Image, ImageChops

scenes = defaultdict(dict)
for shot in json.loads(Path('output/visual-parity.json').read_text())['screenshots']:
    scenes[(shot['mode'], shot['theme'], shot['state'])][shot['variant']] = shot
results = []
for scene, variants in scenes.items():
    legacy, current = variants['legacy'], variants['v3']
    a, b = Image.open(legacy['path']).convert('RGB'), Image.open(current['path']).convert('RGB')
    if a.size != b.size:
        raise RuntimeError(f'Different image dimensions: {scene}')
    difference = ImageChops.difference(a, b)
    changed = sum(max(pixel) > 8 for pixel in difference.getdata())
    results.append({'scene': scene, 'changedPixels': changed, 'ratio': changed / (a.width * a.height),
                    'geometryEqual': legacy['geometry'] == current['geometry'], 'bbox': difference.getbbox()})
Path('output/visual-difference.json').write_text(json.dumps(results, indent=2) + '\n')
print(json.dumps(results, indent=2))
if any(row['changedPixels'] or not row['geometryEqual'] for row in results):
    raise SystemExit(1)
