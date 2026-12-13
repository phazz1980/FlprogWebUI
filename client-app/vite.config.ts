import { defineConfig, Plugin } from 'vite';
import os from 'node:os';
import http from 'node:http';

function parseSubnet(raw: string): string | null {
  const s = raw.trim().replace(/^https?:\/\//i, '').split(/[/?#]/)[0]?.split(':')[0] ?? '';
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const o = m.slice(1).map(Number);
  if (o.some((x) => x > 255) || o[0] === 0 || o[0] === 127 || (o[0] === 169 && o[1] === 254)) return null;
  return `${o[0]}.${o[1]}.${o[2]}`;
}

function maskBits(netmask: string): number {
  return netmask
    .split('.')
    .reduce((acc, part) => acc + Number(part).toString(2).split('1').length - 1, 0);
}

function httpPing(ip: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      resolve(ok);
    };
    const req = http.get(
      { host: ip, port, path: '/ping', timeout: timeoutMs, headers: { Connection: 'close' } },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          data += c;
          if (data.includes('ESP32-WEBUI')) {
            res.destroy();
            finish(true);
          }
        });
        res.on('end', () => finish(data.includes('ESP32-WEBUI')));
        res.on('error', () => finish(false));
      },
    );
    const hardTimer = setTimeout(() => {
      req.destroy();
      finish(false);
    }, timeoutMs);
    req.on('timeout', () => {
      req.destroy();
      finish(false);
    });
    req.on('error', () => finish(false));
  });
}

function httpGetText(url: string, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      if ((res.statusCode ?? 500) >= 400) {
        res.resume();
        return resolve(null);
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(data));
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

async function scanTargets(ips: string[], port: number, timeoutMs: number) {
  const found: Array<{ ip: string; port: number; title: string }> = [];
  let idx = 0;
  const worker = async () => {
    while (idx < ips.length) {
      const ip = ips[idx++];
      if (!(await httpPing(ip, port, timeoutMs))) continue;
      await new Promise((r) => setTimeout(r, 60));
      let title = `ESP (${ip})`;
      const cfg = await httpGetText(`http://${ip}:${port}/config`, 2000);
      if (cfg) {
        try {
          const t = JSON.parse(cfg)?.title;
          if (typeof t === 'string' && t.trim()) title = t.trim();
        } catch { /* ignore */ }
      }
      found.push({ ip, port, title });
    }
  };
  await Promise.all(Array.from({ length: Math.min(64, ips.length) }, worker));
  return found;
}

function devLanScanPlugin(): Plugin {
  return {
    name: 'dev-lan-scan',
    configureServer(server) {
      server.middlewares.use('/__dev/scan_lan', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end();
          return;
        }
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', async () => {
          try {
            const parsed = body ? JSON.parse(body) : {};
            const port = Number(parsed.port) || 80;
            const knownUrls: string[] = Array.isArray(parsed.knownUrls) ? parsed.knownUrls : [];
            const selfIps = new Set<string>();
            const ifaceSubnets: string[] = [];
            for (const addrs of Object.values(os.networkInterfaces())) {
              for (const a of addrs ?? []) {
                if (a.family === 'IPv4' && !a.internal && maskBits(a.netmask) < 30) {
                  selfIps.add(a.address);
                  const sub = parseSubnet(a.address);
                  if (sub) ifaceSubnets.push(sub);
                }
              }
            }
            const prio = (s: string) =>
              s === '192.168.56' || s === '192.168.137' ? 2 : s.startsWith('192.168.') ? 0 : s.startsWith('10.') ? 1 : 2;
            const hasLan = ifaceSubnets.some((s) => prio(s) <= 1);
            const seen = new Set<string>();
            const stage1: string[] = [];
            for (const u of knownUrls) {
              const s = parseSubnet(u);
              if (s && !seen.has(s)) { seen.add(s); stage1.push(s); }
            }
            for (const s of [...ifaceSubnets]
              .filter((x) => !hasLan || prio(x) <= 1)
              .sort((a, b) => prio(a) - prio(b))) {
              if (!seen.has(s) && stage1.length < 4) { seen.add(s); stage1.push(s); }
            }
            const buildIps = (subs: string[], extra: string[]) => {
              const out: string[] = [];
              for (const s of subs) {
                for (let h = 1; h <= 254; h++) {
                  const ip = `${s}.${h}`;
                  if (!selfIps.has(ip)) out.push(ip);
                }
              }
              for (const ip of extra) if (!selfIps.has(ip)) out.push(ip);
              return out;
            };
            const extra = seen.has('192.168.4') ? [] : ['192.168.4.1'];
            const scannedSubnets = stage1.map((s) => `${s}.x`).concat(extra);
            let devices = await scanTargets(buildIps(stage1, extra), port, 1200);
            if (devices.length === 0) {
              const fb = ['192.168.1', '192.168.0', '192.168.4', '10.0.0'].filter((s) => !seen.has(s));
              if (fb.length) {
                scannedSubnets.push(...fb.map((s) => `${s}.x`));
                devices = await scanTargets(buildIps(fb, []), port, 900);
              }
            }
            devices.sort((a, b) => a.ip.split('.').reduce((acc, n, i) => acc + Number(n) * 256 ** (3 - i), 0) - b.ip.split('.').reduce((acc, n, i) => acc + Number(n) * 256 ** (3 - i), 0));
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ devices, scannedSubnets }));
          } catch (err) {
            res.statusCode = 500;
            res.end(String(err));
          }
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [devLanScanPlugin()],
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
  },
});
