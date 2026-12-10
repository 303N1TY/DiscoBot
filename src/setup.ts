/**
 * Logique pure de l'assistant d'installation (`scripts/setup.ts`) : lecture/écriture du `.env`,
 * contrôle des valeurs saisies, lien d'invitation. Aucun effet ici (pas de réseau, pas de fichier).
 */
import { parse } from 'dotenv';

/**
 * Permissions demandées à l'invitation : voir les salons, envoyer des messages, ajouter des réactions,
 * lire l'historique, se connecter, parler, définir le statut du salon vocal.
 */
export const INVITE_PERMISSIONS = '281474979925056';

/** Drapeaux d'application Discord : intent « Message Content » accordé (complet ou < 100 serveurs). */
const GATEWAY_MESSAGE_CONTENT = 1 << 18;
const GATEWAY_MESSAGE_CONTENT_LIMITED = 1 << 19;

export function inviteUrl(appId: string, guildId?: string): string {
  const base = `https://discord.com/oauth2/authorize?client_id=${appId}&scope=bot%20applications.commands&permissions=${INVITE_PERMISSIONS}`;
  return guildId ? `${base}&guild_id=${guildId}&disable_guild_select=true` : base;
}

/** Nettoie une valeur collée : espaces, guillemets autour, préfixe « Bot ». */
export function cleanInput(raw: string): string {
  let v = raw.trim();
  if (v.length >= 2 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) v = v.slice(1, -1).trim();
  return v.replace(/^Bot\s+/i, '');
}

/** Forme d'un token de bot : trois segments base64url séparés par des points. */
export function looksLikeBotToken(token: string): boolean {
  return /^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(token);
}

/** Le premier segment du token est l'identifiant du bot (= celui de l'application), encodé en base64. */
export function appIdFromToken(token: string): string | undefined {
  const first = token.split('.')[0];
  if (!first) return undefined;
  const id = Buffer.from(first, 'base64').toString('utf8');
  return /^\d{17,21}$/.test(id) ? id : undefined;
}

export function hasMessageContentIntent(flags: number): boolean {
  return (flags & (GATEWAY_MESSAGE_CONTENT | GATEWAY_MESSAGE_CONTENT_LIMITED)) !== 0;
}

export function looksLikeTailscaleKey(key: string): boolean {
  return /^tskey-[\w-]+$/.test(key);
}

/** Affiche un secret sans le révéler : « abcd…wxyz ». */
export function maskSecret(secret: string): string {
  return secret.length <= 10 ? '•'.repeat(secret.length) : `${secret.slice(0, 4)}…${secret.slice(-4)}`;
}

export function parseEnv(text: string): Record<string, string> {
  return parse(text);
}

function formatValue(v: string): string {
  if (!/[\s#"'`\\]/.test(v)) return v;
  return v.includes("'") ? `"${v}"` : `'${v}'`;
}

/**
 * Produit le `.env` à partir du modèle (`.env.example`) : chaque ligne `CLE=` du modèle reçoit la valeur
 * connue, les commentaires restent. Les clés absentes du modèle sont ajoutées à la fin.
 */
export function renderEnv(template: string, values: Record<string, string | undefined>): string {
  const seen = new Set<string>();
  const lines = template.split(/\r?\n/).map((line) => {
    const key = /^\s*([A-Za-z_][\w.-]*)\s*=/.exec(line)?.[1];
    if (!key || seen.has(key)) return line;
    seen.add(key);
    const v = values[key];
    return v === undefined ? line : `${key}=${formatValue(v)}`;
  });
  const extra = Object.entries(values).filter(([k, v]) => !seen.has(k) && v !== undefined);
  if (extra.length) {
    while (lines.length && lines.at(-1) === '') lines.pop();
    lines.push('', '# --- Autres réglages', ...extra.map(([k, v]) => `${k}=${formatValue(v!)}`));
  }
  return `${lines.join('\n').replace(/\n+$/, '')}\n`;
}
