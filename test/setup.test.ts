import { describe, expect, it } from 'vitest';
import {
  appIdFromToken,
  cleanInput,
  hasMessageContentIntent,
  inviteUrl,
  looksLikeBotToken,
  looksLikeTailscaleKey,
  maskSecret,
  parseEnv,
  renderEnv,
} from '../src/setup.js';

/** Faux token au bon format : id encodé en base64 + deux segments aléatoires. */
const ID = '1234567890123456789';
const TOKEN = `${Buffer.from(ID).toString('base64').replace(/=+$/, '')}.GaBcDe.abcdefghijklmnopqrstuvwxyz0123456789AB`;

describe('assistant d’installation', () => {
  it('nettoie une valeur collée (espaces, guillemets, préfixe Bot)', () => {
    expect(cleanInput('  "abc"  ')).toBe('abc');
    expect(cleanInput("'abc'")).toBe('abc');
    expect(cleanInput(`Bot ${TOKEN}`)).toBe(TOKEN);
    expect(cleanInput('"')).toBe('"');
  });

  it('reconnaît la forme d’un token et en tire l’id de l’application', () => {
    expect(looksLikeBotToken(TOKEN)).toBe(true);
    expect(looksLikeBotToken('mon-token')).toBe(false);
    expect(looksLikeBotToken('a.b.c')).toBe(false);
    expect(appIdFromToken(TOKEN)).toBe(ID);
    expect(appIdFromToken('pas-du-base64.x.y')).toBeUndefined();
  });

  it('lit l’intent Message Content dans les drapeaux de l’application', () => {
    expect(hasMessageContentIntent(0)).toBe(false);
    expect(hasMessageContentIntent(1 << 18)).toBe(true);
    expect(hasMessageContentIntent(1 << 19)).toBe(true);
    expect(hasMessageContentIntent(1 << 23)).toBe(false);
  });

  it('construit le lien d’invitation, éventuellement ciblé sur un serveur', () => {
    const url = new URL(inviteUrl(ID));
    expect(url.searchParams.get('client_id')).toBe(ID);
    expect(url.searchParams.get('scope')).toBe('bot applications.commands');
    // Se connecter (1<<20) et Parler (1<<21) sont indispensables
    const perms = BigInt(url.searchParams.get('permissions')!);
    expect(perms & (1n << 20n)).not.toBe(0n);
    expect(perms & (1n << 21n)).not.toBe(0n);
    expect(new URL(inviteUrl(ID, '42')).searchParams.get('guild_id')).toBe('42');
  });

  it('vérifie la forme d’une clé Tailscale et masque les secrets', () => {
    expect(looksLikeTailscaleKey('tskey-auth-kAbc123CNTRL-xyz')).toBe(true);
    expect(looksLikeTailscaleKey('auth-123')).toBe(false);
    expect(maskSecret('abcdefghijklmnop')).toBe('abcd…mnop');
    expect(maskSecret('court')).toBe('•••••');
  });
});

describe('renderEnv', () => {
  const template = ['# Discord', 'DISCORD_TOKEN=', 'DISCORD_APP_ID=', '', '# Audio', 'TARGET_LUFS=-14', ''].join('\n');

  it('remplit les clés du modèle et garde les commentaires et valeurs par défaut', () => {
    const out = renderEnv(template, { DISCORD_TOKEN: TOKEN, DISCORD_APP_ID: ID });
    expect(out).toBe(['# Discord', `DISCORD_TOKEN=${TOKEN}`, `DISCORD_APP_ID=${ID}`, '', '# Audio', 'TARGET_LUFS=-14', ''].join('\n'));
  });

  it('conserve les clés inconnues du modèle en fin de fichier', () => {
    const out = renderEnv(template, { DISCORD_TOKEN: 't', CUSTOM: 'x' });
    expect(out.endsWith('# --- Autres réglages\nCUSTOM=x\n')).toBe(true);
  });

  it('met entre guillemets les valeurs qui le nécessitent (aller-retour sans perte)', () => {
    const values = { DISCORD_TOKEN: 'a b#c', DISCORD_APP_ID: "it's", TARGET_LUFS: '' };
    const back = parseEnv(renderEnv(template, values));
    expect(back).toMatchObject(values);
  });

  it('fonctionne sans modèle (fichier .env.example absent)', () => {
    expect(parseEnv(renderEnv('', { DISCORD_TOKEN: 't', DISCORD_APP_ID: '1' }))).toEqual({ DISCORD_TOKEN: 't', DISCORD_APP_ID: '1' });
  });
});
