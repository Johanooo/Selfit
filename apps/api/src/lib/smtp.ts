/**
 * En liten SMTP-klient (skickar mejl via t.ex. Hostingers mejlserver) utan extra paket.
 *
 * - Port 465: krypterat från början (SSL/TLS). Port 587: börjar okrypterat och byter till kryptering (STARTTLS).
 * - Lösenordet skickas aldrig okrypterat, utom till en server på den egna datorn (används i tester).
 */
import net from 'node:net';
import tls from 'node:tls';

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  /** Hur servern hälsar oss (EHLO). */
  clientName?: string;
  timeoutMs?: number;
}

type Reply = { code: number; lines: string[] };

class Conversation {
  private buffer = '';
  private waiting: ((r: Reply) => void)[] = [];
  private replies: Reply[] = [];
  private pending: string[] = [];
  private failed: Error | null = null;
  private onFail: ((e: Error) => void)[] = [];

  constructor(public socket: net.Socket | tls.TLSSocket) {
    this.attach(socket);
  }

  attach(socket: net.Socket | tls.TLSSocket) {
    this.socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.read(chunk));
    socket.on('error', (e) => this.fail(e));
    socket.on('close', () => this.fail(new Error('Mejlservern stängde anslutningen.')));
  }

  private fail(e: Error) {
    if (this.failed) return;
    this.failed = e;
    for (const f of this.onFail.splice(0)) f(e);
  }

  private read(chunk: string) {
    this.buffer += chunk;
    let i: number;
    while ((i = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, i).replace(/\r$/, '');
      this.buffer = this.buffer.slice(i + 1);
      this.pending.push(line.slice(4));
      // "250-…" betyder att fler rader kommer, "250 …" är sista raden.
      if (line[3] !== '-') {
        const reply = { code: Number(line.slice(0, 3)), lines: this.pending };
        this.pending = [];
        const w = this.waiting.shift();
        if (w) w(reply);
        else this.replies.push(reply);
      }
    }
  }

  reply(timeoutMs: number): Promise<Reply> {
    const ready = this.replies.shift();
    if (ready) return Promise.resolve(ready);
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Mejlservern svarade inte i tid.')), timeoutMs);
      this.onFail.push((e) => {
        clearTimeout(timer);
        reject(e);
      });
      this.waiting.push((r) => {
        clearTimeout(timer);
        resolve(r);
      });
    });
  }

  /** Byter till en ny (krypterad) anslutning efter STARTTLS. */
  detach() {
    this.socket.removeAllListeners('data');
    this.socket.removeAllListeners('error');
    this.socket.removeAllListeners('close');
  }
}

const isLocal = (host: string) => host === 'localhost' || host === '127.0.0.1' || host === '::1';
/** Rader som börjar med punkt dubbleras, annars tror servern att mejlet är slut. */
const dotStuff = (raw: string) => raw.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');

export async function smtpSend(cfg: SmtpConfig, envelope: { from: string; to: string[] }, raw: string) {
  const timeout = cfg.timeoutMs ?? 20_000;
  const secure = cfg.port === 465;
  const socket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
    const s = secure ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }) : net.connect({ host: cfg.host, port: cfg.port });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new Error(`Kunde inte ansluta till ${cfg.host}:${cfg.port}.`));
    }, timeout);
    s.once(secure ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
  });
  const conv = new Conversation(socket);
  const name = cfg.clientName ?? 'selfit.local';

  const expect = async (codes: number[], what: string) => {
    const r = await conv.reply(timeout);
    if (!codes.includes(r.code)) throw new Error(`${what} misslyckades: ${r.code} ${r.lines.join(' ')}`.trim());
    return r;
  };
  const send = async (line: string, codes: number[], what: string) => {
    conv.socket.write(`${line}\r\n`);
    return expect(codes, what);
  };

  try {
    await expect([220], 'Anslutningen');
    let hello = await send(`EHLO ${name}`, [250], 'Hälsningen (EHLO)');
    let encrypted = secure;
    if (!secure && hello.lines.some((l) => /^STARTTLS\b/i.test(l))) {
      await send('STARTTLS', [220], 'Bytet till kryptering (STARTTLS)');
      conv.detach();
      const upgraded = await new Promise<tls.TLSSocket>((resolve, reject) => {
        const t = tls.connect({ socket: conv.socket as net.Socket, servername: cfg.host }, () => resolve(t));
        t.once('error', reject);
      });
      conv.attach(upgraded);
      encrypted = true;
      hello = await send(`EHLO ${name}`, [250], 'Hälsningen (EHLO)');
    }
    if (!encrypted && !isLocal(cfg.host)) throw new Error('Mejlservern erbjuder ingen kryptering. Använd port 465 eller 587.');

    if (cfg.user) {
      const auth = hello.lines.find((l) => /^AUTH\b/i.test(l)) ?? '';
      if (/\bPLAIN\b/i.test(auth) || !/\bLOGIN\b/i.test(auth)) {
        await send(`AUTH PLAIN ${Buffer.from(`\0${cfg.user}\0${cfg.pass}`).toString('base64')}`, [235], 'Inloggningen');
      } else {
        await send('AUTH LOGIN', [334], 'Inloggningen');
        await send(Buffer.from(cfg.user).toString('base64'), [334], 'Inloggningen');
        await send(Buffer.from(cfg.pass).toString('base64'), [235], 'Inloggningen (fel användarnamn eller lösenord?)');
      }
    }

    await send(`MAIL FROM:<${envelope.from}>`, [250], 'Avsändaren');
    for (const to of envelope.to) await send(`RCPT TO:<${to}>`, [250, 251], `Mottagaren ${to}`);
    await send('DATA', [354], 'Mejlet');
    conv.socket.write(`${dotStuff(raw)}\r\n.\r\n`);
    const done = await expect([250], 'Mejlet');
    conv.socket.write('QUIT\r\n');
    return { response: `${done.code} ${done.lines.join(' ')}` };
  } finally {
    setTimeout(() => conv.socket.destroy(), 200).unref?.();
  }
}
