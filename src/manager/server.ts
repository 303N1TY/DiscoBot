/**
 * Serveur local de l'interface (127.0.0.1 uniquement). Chaque appel d'API exige la clé de session
 * transmise à l'ouverture du navigateur : un autre site ouvert dans le navigateur ne peut pas piloter le bot
 * ni lire la configuration. L'en-tête Host est vérifié contre le « DNS rebinding ».
 */
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { App, Result } from './app.js';
import { openExternal } from './open.js';

const STATIC: Record<string, string> = {
  '/': 'index.html',
  '/app.js': 'app.js',
  '/style.css': 'style.css',
  '/logo.svg': 'logo.svg',
};
const TYPES: Record<string, string> = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' };

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data: https://cdn.discordapp.com; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

/** L'en-tête Host doit désigner ce serveur local (sinon : page piégée via DNS rebinding). */
export function allowedHost(host: string | undefined, port: number): boolean {
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 << 10) throw new Error('requête trop grosse');
    chunks.push(c as Buffer);
  }
  if (!size) return {};
  const v = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

export function startServer(app: App, uiDir: string, key: string, preferredPort: number, onQuit: () => void): Promise<{ server: Server; port: number }> {
  let port = 0;

  const actions: Record<string, (b: Record<string, unknown>) => Promise<Result> | Result> = {
    'terms/accept': () => app.acceptTerms(),
    'setup/finish': () => app.finishSetup(),
    'tools/install': async () => {
      await app.tools.installMissing();
      return app.tools.ready ? { ok: true } : { ok: false, message: 'Certains outils n’ont pas pu être installés.' };
    },
    // Plusieurs minutes : lancé en arrière-plan, l'avancement passe par /api/events.
    'dj/install': () => {
      void app.dj.install().then(async () => {
        // Le bot doit redémarrer pour voir le nouveau Python.
        if (app.dj.state.status === 'ok' && app.state().process.status === 'online') await app.restartBot();
      });
      return { ok: true };
    },
    'dj/remove': async () => {
      await app.dj.remove();
      if (app.state().process.status === 'online') await app.restartBot();
      return { ok: true };
    },
    'tools/detect': async () => {
      await app.tools.detect();
      return { ok: true };
    },
    'tools/update-ytdlp': async () => {
      const msg = await app.tools.updateYtdlp();
      return msg?.startsWith('mise à jour de yt-dlp impossible') ? { ok: false, message: msg } : { ok: true };
    },
    'discord/token': (b) => app.setToken(str(b.token) ?? ''),
    'discord/guilds': () => app.refreshGuilds(),
    spotify: (b) => app.setSpotify(str(b.id), str(b.secret)),
    activity: (b) => app.setActivity(str(b.secret)),
    'activity/publish': () => app.publishActivity(),
    'activity/detect': async () => {
      await app.detectTailscale();
      return { ok: true };
    },
    'bot/start': () => app.startBot(),
    'bot/stop': () => app.stopBot(),
    'bot/restart': () => app.restartBot(),
    'settings/run-on-launch': (b) => app.setRunOnLaunch(b.on === true),
    'settings/autostart': (b) => app.setAutostart(b.on === true),
    'open/data': () => {
      openExternal(app.dataDir, true);
      return { ok: true };
    },
    quit: () => {
      setTimeout(onQuit, 200);
      return { ok: true };
    },
  };

  const server = createServer(async (req, res) => {
    try {
      if (!allowedHost(req.headers.host, port)) return send(res, 403, { ok: false, message: 'Hôte refusé' });
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);

      // Ping sans clé : permet à une deuxième ouverture de DiscoBot de retrouver celle qui tourne.
      if (url.pathname === '/api/ping') return send(res, 200, { app: 'discobot', pid: process.pid });

      if (url.pathname.startsWith('/api/')) {
        const given = req.headers['x-discobot-key'] ?? url.searchParams.get('key');
        if (given !== key) return send(res, 401, { ok: false, message: 'Session expirée : rouvre DiscoBot.' });

        if (url.pathname === '/api/events' && req.method === 'GET') {
          res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
          const write = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
          write('state', app.state());
          write('logs', app.bot.lines);
          const off = app.subscribe(write);
          const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
          req.on('close', () => {
            off();
            clearInterval(ping);
          });
          return;
        }
        if (url.pathname === '/api/state' && req.method === 'GET') return send(res, 200, app.state());

        const action = actions[url.pathname.slice('/api/'.length)];
        if (!action || req.method !== 'POST') return send(res, 404, { ok: false, message: 'Action inconnue' });
        // Une requête d'un autre site porterait son origine : refusée même avec la bonne clé.
        const origin = req.headers.origin;
        if (origin && !allowedHost(origin.replace(/^http:\/\//, ''), port)) return send(res, 403, { ok: false, message: 'Origine refusée' });
        const result = await action(await readBody(req));
        return send(res, result.ok ? 200 : 400, { ...result, state: app.state() });
      }

      const file = STATIC[url.pathname];
      if (!file || req.method !== 'GET') return send(res, 404, { ok: false, message: 'Introuvable' });
      const body = await readFile(join(uiDir, file));
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': `${TYPES[file.split('.').pop()!]}; charset=utf-8` });
      res.end(body);
    } catch (e) {
      send(res, 500, { ok: false, message: (e as Error).message });
    }
  });

  return new Promise((resolve, reject) => {
    const listen = (p: number) => {
      server.once('error', (e: NodeJS.ErrnoException) => {
        if (e.code === 'EADDRINUSE' && p !== 0) return listen(0);
        reject(e);
      });
      server.listen(p, '127.0.0.1', () => {
        port = (server.address() as { port: number }).port;
        resolve({ server, port });
      });
    };
    listen(preferredPort);
  });
}
