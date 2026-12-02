import { execFile, spawn } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import path from 'node:path';

const execFileAsync = promisify(execFile);
const serverFile = fileURLToPath(new URL('./server.js', import.meta.url));
const port = Number(process.env.PORT ?? 3000);

async function ownerPageStatus(page) {
  try {
    const response = await fetch(page, { redirect: 'manual', signal: AbortSignal.timeout(950) });
    return response.ok && (await response.text()).includes('<meta name="gerga-cuts-page" content="owner">')
      ? 'ready'
      : 'occupied';
  } catch {
    return 'offline';
  }
}

async function ensureServer(page) {
  const status = await ownerPageStatus(page);
  if (status === 'ready') return;
  if (status === 'occupied') {
    throw new Error(`Na portu ${port} već je pokrenut drugi server. Zatvori ga pa pokušaj ponovo.`);
  }

  const child = spawn(process.execPath, [serverFile], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  let startFailed = false;
  child.once('error', () => { startFailed = true; });
  child.unref();

  for (let attempt = 0; attempt < 16 && !startFailed; attempt++) {
    await wait(250);
    if (await ownerPageStatus(page) === 'ready') return;
    if (child.exitCode !== null) break;
  }
  child.kill();
  throw new Error('Gerga Cuts nije mogao da pokrene stranicu za vlasnika.');
}

async function openOwner() {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Za otvaranje rasporeda potreban je važeći broj lokalnog porta.');
  }

  const page = `http://127.0.0.1:${port}/vlasnik`;
  await ensureServer(page);

  try {
    const commandShell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'cmd.exe');
    await execFileAsync(commandShell, ['/d', '/c', 'start', '', page], { windowsHide: true });
  } catch {
    throw new Error('Pregledač nije mogao da se otvori. Pokušaj ponovo.');
  }
}

openOwner().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
