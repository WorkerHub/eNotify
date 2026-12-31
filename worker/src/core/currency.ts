interface ExchangeRateCache {
  rates: Record<string, number>;
  timestamp: number;
}

const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours freshness window
const CACHE_KV_TTL_S = 14 * 24 * 60 * 60; // 14 days KV retention so stale fallback works

export async function getExchangeRates(
  kv: KVNamespace,
  baseCurrency: string,
): Promise<Record<string, number>> {
  const cacheKey = `exchange_rates:${baseCurrency}`;

  const cached = await kv.get<ExchangeRateCache>(cacheKey, "json");
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return { ...cached.rates, [baseCurrency]: 1 };
  }

  let response: Response;
  try {
    response = await fetch(
      `https://api.frankfurter.dev/latest?from=${encodeURIComponent(baseCurrency)}`,
      { signal: AbortSignal.timeout(5000) },
    );
  } catch (err) {
    if (cached) return { ...cached.rates, [baseCurrency]: 1 };
    throw err;
  }

  if (!response.ok) {
    // Return stale cached data as fallback rather than surfacing a fetch error
    if (cached) return { ...cached.rates, [baseCurrency]: 1 };
    throw new Error(
      `Failed to fetch exchange rates for ${baseCurrency}: HTTP ${response.status}`,
    );
  }

  const data = (await response.json()) as { rates: Record<string, number> };
  const rates = { ...data.rates, [baseCurrency]: 1 };

  await kv.put(
    cacheKey,
    JSON.stringify({
      rates,
      timestamp: Date.now(),
    } satisfies ExchangeRateCache),
    { expirationTtl: CACHE_KV_TTL_S },
  );

  return rates;
}

/**
 * Convert `amount` from `from` to `to` using the provided rate map.
 * `rates` is the map returned by getExchangeRates(kv, baseCurrency),
 * keyed FROM baseCurrency (with `rates[baseCurrency] = 1`).
 */
export function convertAmount(
  amount: number,
  from: string,
  to: string,
  rates: Record<string, number>,
): number {
  if (from === to) return amount;

  const rateFrom = rates[from];
  const rateTo = rates[to];

  if (
    typeof rateFrom === "number" &&
    rateFrom > 0 &&
    typeof rateTo === "number" &&
    rateTo > 0
  ) {
    return (amount / rateFrom) * rateTo;
  }

  return amount;
}
