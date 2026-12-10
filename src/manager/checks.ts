/** Vérifications en ligne des valeurs saisies (Discord, Spotify), partagées par l'application et l'assistant en console. */

const TIMEOUT_MS = 15_000;

export type BotInfo = { id: string; name: string; avatarUrl?: string; messageContent: boolean };
export type GuildInfo = { id: string; name: string; iconUrl?: string };

/** Résultat d'une vérification : ok, refusé par le service, ou service injoignable. */
export type Check<T> = { ok: true; value: T } | { ok: false; reason: 'refused' | 'network'; message: string };

const networkFail = (e: unknown): Check<never> => ({
  ok: false,
  reason: 'network',
  message: `Impossible de joindre le service (${(e as Error).message}). Vérifie la connexion Internet.`,
});

async function getJson<T>(url: string, headers: Record<string, string>): Promise<{ status: number; body?: T }> {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  return { status: res.status, body: res.ok ? ((await res.json()) as T) : undefined };
}

async function clientCredentials(url: string, id: string, secret: string, extra = ''): Promise<number> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `grant_type=client_credentials${extra}`,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return res.status;
}

const api = 'https://discord.com/api/v10';

export async function checkBotToken(token: string): Promise<Check<BotInfo>> {
  try {
    const auth = { Authorization: `Bot ${token}` };
    const app = await getJson<{ id: string; name: string; flags?: number }>(`${api}/applications/@me`, auth);
    if (app.status === 401) {
      return { ok: false, reason: 'refused', message: 'Discord refuse ce token. S’il a été régénéré entre-temps, refais « Reset Token » et colle le nouveau.' };
    }
    if (!app.body) return { ok: false, reason: 'network', message: `Réponse inattendue de Discord (HTTP ${app.status}).` };
    const me = await getJson<{ id: string; avatar?: string | null }>(`${api}/users/@me`, auth);
    const avatar = me.body?.avatar;
    const flags = app.body.flags ?? 0;
    return {
      ok: true,
      value: {
        id: app.body.id,
        name: app.body.name,
        avatarUrl: avatar ? `https://cdn.discordapp.com/avatars/${me.body!.id}/${avatar}.png?size=128` : undefined,
        messageContent: (flags & ((1 << 18) | (1 << 19))) !== 0,
      },
    };
  } catch (e) {
    return networkFail(e);
  }
}

export async function listBotGuilds(token: string): Promise<Check<GuildInfo[]>> {
  try {
    const r = await getJson<Array<{ id: string; name: string; icon?: string | null }>>(`${api}/users/@me/guilds`, { Authorization: `Bot ${token}` });
    if (!r.body) return { ok: false, reason: r.status === 401 ? 'refused' : 'network', message: `Discord a répondu HTTP ${r.status}.` };
    return {
      ok: true,
      value: r.body.map((g) => ({ id: g.id, name: g.name, iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64` : undefined })),
    };
  } catch (e) {
    return networkFail(e);
  }
}

export async function checkSpotify(id: string, secret: string): Promise<Check<true>> {
  try {
    const status = await clientCredentials('https://accounts.spotify.com/api/token', id, secret);
    return status === 200 ? { ok: true, value: true } : { ok: false, reason: 'refused', message: `Spotify refuse ces clés (HTTP ${status}).` };
  } catch (e) {
    return networkFail(e);
  }
}

export async function checkDiscordClientSecret(appId: string, secret: string): Promise<Check<true>> {
  try {
    const status = await clientCredentials(`${api}/oauth2/token`, appId, secret, '&scope=identify');
    return status === 200 ? { ok: true, value: true } : { ok: false, reason: 'refused', message: `Discord refuse ce Client Secret (HTTP ${status}).` };
  } catch (e) {
    return networkFail(e);
  }
}
