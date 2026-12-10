/** Ouvre un lien dans le navigateur par défaut, ou un dossier dans l'explorateur de fichiers. */
import { spawn } from 'node:child_process';

export function openExternal(target: string, folder = false): void {
  const [cmd, ...args] =
    process.platform === 'win32'
      ? folder
        ? ['explorer.exe', target]
        : ['rundll32', 'url.dll,FileProtocolHandler', target]
      : process.platform === 'darwin'
        ? ['open', target]
        : ['xdg-open', target];
  try {
    spawn(cmd!, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
  } catch {
    // Pas de navigateur : le lien est affiché de toute façon.
  }
}
