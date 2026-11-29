import { config } from '../../config';
import { redis } from '../../lib/redis';

/**
 * Stato dell'AI usata da Linko (DeepSeek: concetti della ricerca, "cerca simili", riassunti,
 * tagging): tipo, modello e credito residuo. Il saldo viene dall'API del provider e si aggiorna
 * piano, quindi è messo in cache qualche minuto per non interrogarla a ogni apertura.
 */

const CACHE_KEY = 'watch:ai-status:v1';
const TTL_S = 300; // 5 minuti
const FAIL_TTL_S = 30; // dopo un errore si riprova presto

export interface AiStatus {
  provider: string;
  model: string;
  configured: boolean;
  balance: { currency: string; total: number } | null;
  available: boolean | null;
  error?: string;
  checkedAt: string;
}

async function fetchBalance(): Promise<Pick<AiStatus, 'balance' | 'available' | 'error'>> {
  try {
    const res = await fetch(`${config.DEEPSEEK_BASE_URL}/user/balance`, {
      headers: { Authorization: `Bearer ${config.DEEPSEEK_API_KEY}` },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return { balance: null, available: null, error: `HTTP ${res.status}` };
    const data = (await res.json()) as { is_available?: boolean; balance_infos?: { currency: string; total_balance: string }[] };
    const info = data.balance_infos?.[0];
    return {
      available: data.is_available ?? null,
      balance: info ? { currency: info.currency, total: Number(info.total_balance) } : null,
    };
  } catch (err) {
    return { balance: null, available: null, error: (err as Error).message };
  }
}

export async function getAiStatus(): Promise<AiStatus> {
  const base = { provider: 'DeepSeek', model: config.DEEPSEEK_MODEL, configured: Boolean(config.DEEPSEEK_API_KEY) };
  if (!config.DEEPSEEK_API_KEY) {
    return { ...base, balance: null, available: null, checkedAt: new Date().toISOString() };
  }
  const cached = await redis.get(CACHE_KEY).catch(() => null);
  if (cached) return JSON.parse(cached) as AiStatus;
  const bal = await fetchBalance();
  const status: AiStatus = { ...base, ...bal, checkedAt: new Date().toISOString() };
  await redis.set(CACHE_KEY, JSON.stringify(status), 'EX', bal.error ? FAIL_TTL_S : TTL_S).catch(() => undefined);
  return status;
}
