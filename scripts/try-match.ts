/** Teste l'association Spotify -> source sur un lien réel :  npx tsx scripts/try-match.ts <lien spotify> [n] */
import { resolveQuery, matchSpotify } from '../src/sources/resolve.js';

const [url, n = '5'] = process.argv.slice(2);
if (!url) throw new Error('Usage : npx tsx scripts/try-match.ts <lien spotify> [n]');
const res = await resolveQuery(url, 'test');
console.log(`${res.collection ?? 'Morceau'} : ${res.items.length} morceau(x)${res.note ? `\n(${res.note})` : ''}`);
for (const it of res.items.slice(0, Number(n))) {
  const t0 = Date.now();
  try {
    const m = await matchSpotify(it.spotify!);
    console.log(`✅ ${it.meta.artist} – ${it.meta.title}\n   → ${m.pageUrl}\n   ${m.info} [${Date.now() - t0} ms]`);
  } catch (e) {
    console.log(`❌ ${it.meta.artist} – ${it.meta.title} : ${(e as Error).message}`);
  }
}
