/** Extraction d'un fichier d'une archive zip, sans dépendance (Node n'a pas de lecteur zip intégré). */
import { inflateRawSync } from 'node:zlib';

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Renvoie le contenu de l'entrée `name` (chemin exact ou nom de fichier final), ou undefined si absente. */
export function extractZipEntry(zip: Buffer, name: string): Buffer | undefined {
  // Fin de répertoire central : dans les 64 Ko + 22 octets de la fin (commentaire éventuel).
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (zip.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('archive zip invalide');
  const count = zip.readUInt16LE(eocd + 10);
  let p = zip.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (zip.readUInt32LE(p) !== CENTRAL) throw new Error('répertoire zip invalide');
    const method = zip.readUInt16LE(p + 10);
    const compressed = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    const entry = zip.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (entry !== name && entry.split('/').at(-1) !== name) continue;
    if (zip.readUInt32LE(local) !== LOCAL) throw new Error('entrée zip invalide');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + compressed);
    if (method === 0) return Buffer.from(data);
    if (method === 8) return inflateRawSync(data);
    throw new Error(`compression zip non prise en charge (${method})`);
  }
  return undefined;
}
