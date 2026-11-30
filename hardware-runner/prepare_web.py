"""Use the upstream simulator inside the assistant without registering a service worker."""
from pathlib import Path
import re
p=Path('/opt/circuitjs/circuitjs.html');s=p.read_text()
s=re.sub(r'<link[^>]*rel="manifest"[^>]*>','',s)
s=re.sub(r'<script\b[^>]*>(?:(?!</script>).)*serviceWorker(?:(?!</script>).)*</script>','',s,flags=re.S)
p.write_text(s)
