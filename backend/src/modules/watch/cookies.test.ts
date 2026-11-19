import { describe, expect, it } from 'vitest';
import { cleanUserAgent, CookieInputError, domainOf, parseCookieInput } from './cookies';
import { decrypt, encrypt, loadKey } from '../../utils/secret-box';

describe('parseCookieInput: comando curl', () => {
  const UA = 'Mozilla/5.0 (X11; Linux x86_64) Chrome/130.0';

  it('Chrome: cookie in -b e User-Agent in -H', () => {
    const r = parseCookieInput(
      `curl 'https://esempio.it/forum/' \\\n  -H 'accept: text/html' \\\n  -b 'a=1; b=x%2Cy' \\\n  -H 'user-agent: ${UA}'`,
      'esempio.it',
    );
    expect(r.header).toBe('a=1; b=x%2Cy');
    expect(r.names).toEqual(['a', 'b']);
    expect(r.userAgent).toBe(UA);
  });

  it('Firefox: intestazioni con maiuscole e --compressed', () => {
    const r = parseCookieInput(
      `curl 'https://www.esempio.it/' --compressed -H 'User-Agent: ${UA}' -H 'Cookie: a=1; b=2' -H 'Referer: https://altro.it/'`,
      'esempio.it',
    );
    expect(r.header).toBe('a=1; b=2');
    expect(r.userAgent).toBe(UA);
  });

  it("virgolette doppie, $'…' e --cookie / --user-agent / --url", () => {
    expect(parseCookieInput(`curl "https://esempio.it/" -H "Cookie: a=\\"1\\""`, 'esempio.it').header).toBe('a="1"');
    expect(parseCookieInput(`curl 'https://esempio.it/' -b $'a=it\\'s; b=\\x41'`, 'esempio.it').header).toBe("a=it's; b=A");
    const r = parseCookieInput(`curl --url https://esempio.it/ --cookie 'a=1' --user-agent 'Test/1'`, 'esempio.it');
    expect(r).toMatchObject({ header: 'a=1', userAgent: 'Test/1' });
  });

  it('"Copia come cURL (cmd)" di Windows', () => {
    const r = parseCookieInput(
      'curl ^"https://esempio.it/^" ^\n  -H ^"accept: */*^" ^\n  -b ^"a=1; b=2%^3D^" ^\n  -H ^"user-agent: Test/1^"',
      'esempio.it',
    );
    expect(r).toMatchObject({ header: 'a=1; b=2%3D', userAgent: 'Test/1' });
  });

  it('"Copia come cURL (cmd)" di Brave: --url, ^%^, ^\\^" e righe con CRLF', () => {
    const r = parseCookieInput(
      [
        'curl --url ^"https://esempio.it/^" ^',
        '  -H ^"sec-ch-ua: ^\\^"Brave^\\^";v=^\\^"156^\\^"^" ^',
        '  -b ^"a=1; user=12^%^2Cabc^" ^',
        '  -H ^"user-agent: Mozilla/5.0 ^(Windows NT 10.0^) Chrome/156.0.0.0^"',
      ].join('\r\n'),
      'esempio.it',
    );
    expect(r).toMatchObject({ header: 'a=1; user=12%2Cabc', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/156.0.0.0' });
  });

  it('rifiuta un comando di un altro sito, senza cookie o troncato', () => {
    expect(() => parseCookieInput(`curl 'https://altro.it/' -b 'a=1'`, 'esempio.it')).toThrow(/altro\.it/);
    expect(() => parseCookieInput(`curl 'https://esempio.it/'`, 'esempio.it')).toThrow(/non ci sono cookie/);
    expect(() => parseCookieInput(`curl 'https://esempio.it/' -b 'a=1`, 'esempio.it')).toThrow(/incompleto/);
  });

  it('non lascia passare a capo nei cookie', () => {
    expect(() => parseCookieInput(`curl 'https://esempio.it/' -b $'a=1\\r\\nX: y'`, 'esempio.it')).toThrow(CookieInputError);
  });
});

describe('domainOf', () => {
  it('ricava il dominio senza www', () => {
    expect(domainOf('https://www.SimpCity.cr/forums/')).toBe('simpcity.cr');
    expect(domainOf('forum.proxmox.com')).toBe('forum.proxmox.com');
  });
  it('rifiuta valori non validi', () => {
    expect(() => domainOf('localhost')).toThrow(CookieInputError);
    expect(() => domainOf('')).toThrow(CookieInputError);
  });
});

describe('parseCookieInput', () => {
  it('legge l\'intestazione Cookie', () => {
    const r = parseCookieInput('Cookie: xf_user=123%2Cabc; __ddg1_=zz ; xf_session=s1', 'simpcity.cr');
    expect(r.header).toBe('xf_user=123%2Cabc; __ddg1_=zz; xf_session=s1');
    expect(r.names).toEqual(['xf_user', '__ddg1_', 'xf_session']);
  });

  it('tiene i valori con "=" interni', () => {
    expect(parseCookieInput('tok=a=b==', 'x.it').header).toBe('tok=a=b==');
  });

  it('legge cookies.txt filtrando per dominio', () => {
    const txt = [
      '# Netscape HTTP Cookie File',
      '.simpcity.cr\tTRUE\t/\tTRUE\t1999999999\txf_user\t42',
      '#HttpOnly_simpcity.cr\tFALSE\t/\tTRUE\t1999999999\txf_session\tabc',
      '.altro.com\tTRUE\t/\tFALSE\t1999999999\tother\tno',
    ].join('\n');
    const r = parseCookieInput(txt, 'simpcity.cr');
    expect(r.names).toEqual(['xf_user', 'xf_session']);
  });

  it('legge il JSON delle estensioni filtrando per dominio', () => {
    const json = JSON.stringify([
      { name: 'xf_user', value: '42', domain: '.simpcity.cr' },
      { name: 'ga', value: '1', domain: '.google.com' },
    ]);
    expect(parseCookieInput(json, 'simpcity.cr').header).toBe('xf_user=42');
  });

  it('blocca caratteri che romperebbero l\'intestazione', () => {
    expect(() => parseCookieInput('a=1\r\nX-Evil: 1', 'x.it')).toThrow(CookieInputError);
    expect(() => parseCookieInput('bad name=1', 'x.it')).toThrow(CookieInputError);
    expect(() => parseCookieInput('soloTesto', 'x.it')).toThrow(CookieInputError);
  });

  it('segnala quando nel file non ci sono cookie del dominio', () => {
    const json = JSON.stringify([{ name: 'a', value: '1', domain: '.google.com' }]);
    expect(() => parseCookieInput(json, 'simpcity.cr')).toThrow(/simpcity\.cr/);
  });
});

describe('cleanUserAgent', () => {
  it('accetta una riga e rifiuta gli a capo', () => {
    expect(cleanUserAgent('  Mozilla/5.0 X ')).toBe('Mozilla/5.0 X');
    expect(cleanUserAgent('')).toBeNull();
    expect(() => cleanUserAgent('a\nb')).toThrow(CookieInputError);
  });
});

describe('secret-box', () => {
  const key = loadKey(Buffer.alloc(32, 7).toString('base64'));

  it('cifra e decifra', () => {
    const box = encrypt('xf_user=42', key);
    expect(box).not.toContain('xf_user');
    expect(decrypt(box, key)).toBe('xf_user=42');
  });

  it('rileva manomissioni e chiavi sbagliate', () => {
    const box = encrypt('segreto', key);
    const [iv, tag, data] = box.split('.');
    const flipped = Buffer.from(data, 'base64');
    flipped[0] ^= 1;
    expect(() => decrypt([iv, tag, flipped.toString('base64')].join('.'), key)).toThrow();
    expect(() => decrypt(box, loadKey(Buffer.alloc(32, 8).toString('base64')))).toThrow();
  });

  it('rifiuta chiavi della lunghezza sbagliata', () => {
    expect(() => loadKey(Buffer.alloc(16).toString('base64'))).toThrow();
    expect(() => loadKey(undefined)).toThrow();
  });
});
