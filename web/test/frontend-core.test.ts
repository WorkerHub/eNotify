import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import { addPeriod, computeDerivedExpiry } from "@/lib/itemDates";
import { solarToLunar } from "@/lib/lunar";
import { describeBackupError } from "@/components/backup/describeBackupError";
import en from "@/locales/en.json";
import zh from "@/locales/zh.json";

afterEach(() => {
  vi.unstubAllGlobals();
});

function flattenKeys(
  obj: Record<string, unknown>,
  prefix = "",
): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [childK, childV] of flattenKeys(
        v as Record<string, unknown>,
        key,
      )) {
        out.set(childK, childV);
      }
    } else {
      out.set(key, String(v ?? ""));
    }
  }
  return out;
}

function placeholders(str: string): string[] {
  return [...str.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
}

describe("itemDates & computeDerivedExpiry", () => {
  it("clamps month-end dates properly on addPeriod", () => {
    expect(addPeriod("2026-01-31", 1, "month")).toBe("2026-02-28");
    expect(addPeriod("2024-01-31", 1, "month")).toBe("2024-02-29");
    expect(addPeriod("2026-03-01", 1, "week")).toBe("2026-03-08");
  });

  it("guards against negative/zero period_value and out-of-range years without looping", () => {
    expect(
      computeDerivedExpiry("2026-01-01", 0, "month", "solar", "2026-06-01"),
    ).toBeNull();
    expect(
      computeDerivedExpiry("2026-01-01", -1, "month", "both", "2026-06-01"),
    ).toBeNull();
    expect(
      computeDerivedExpiry("0001-01-01", 1, "day", "solar", "2026-06-01"),
    ).toBeNull();
    expect(
      computeDerivedExpiry("not-a-date", 1, "month", "solar", "2026-06-01"),
    ).toBeNull();
  });

  it("computes independent solar and lunar expiries in 'both' mode", () => {
    const res = computeDerivedExpiry(
      "2025-01-10",
      1,
      "year",
      "both",
      "2026-06-01",
    );
    expect(res).not.toBeNull();
    expect(res?.solar).toBe("2027-01-10");
    expect(res?.lunar).not.toBeNull();
    expect(res?.lunar).not.toBe(res?.solar);
  });

  it("matches calibrated 2057-2100 Chinese New Year dates and guards pre-epoch Jan 1900", () => {
    expect(solarToLunar(1900, 1, 15)).toBeNull();
    expect(solarToLunar(2057, 2, 4)).toMatchObject({
      lunarYear: 2057,
      month: 1,
      day: 1,
    });
    expect(solarToLunar(2067, 2, 14)).toMatchObject({
      lunarYear: 2067,
      month: 1,
      day: 1,
    });
    expect(solarToLunar(2100, 2, 9)).toMatchObject({
      lunarYear: 2100,
      month: 1,
      day: 1,
    });
  });
});

describe("api client refresh behavior", () => {
  it("attempts token refresh even when skipRedirect is true (e.g. startup /me)", async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: "Expired" }), { status: 401 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "u1", email: "a@b.com" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    const user = await api.get<{ id: string }>("/me", { skipRedirect: true });
    expect(user.id).toBe("u1");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toBe("/api/auth/refresh");
  });

  it("preserves error code and details on public auth 401 responses", async () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: "Bad code",
              code: "INVALID_CODE",
              details: { remaining: 2 },
            }),
            { status: 401 },
          ),
      ),
    );

    await expect(
      api.post("/auth/login", { email: "a@b.com", password: "wrong" }),
    ).rejects.toMatchObject({
      status: 401,
      code: "INVALID_CODE",
      details: { remaining: 2 },
    });
  });
});

describe("describeBackupError", () => {
  it("maps structured ApiError codes to i18n keys", () => {
    const t = ((k: string) => `translated:${k}`) as never;
    const msg = describeBackupError(
      new ApiError(400, "raw", "DECRYPT_FAILED"),
      t,
    );
    expect(msg).toBe("translated:backup.errors.decryptFailed");
  });
});

describe("i18n locale parity", () => {
  it("keeps zh.json and en.json keys and {{var}} placeholders 100% aligned", () => {
    const zhMap = flattenKeys(zh as Record<string, unknown>);
    const enMap = flattenKeys(en as Record<string, unknown>);

    expect([...zhMap.keys()].sort()).toEqual([...enMap.keys()].sort());
    for (const [key, zhVal] of zhMap) {
      const enVal = enMap.get(key) ?? "";
      expect(zhVal.trim().length, `empty zh key: ${key}`).toBeGreaterThan(0);
      expect(enVal.trim().length, `empty en key: ${key}`).toBeGreaterThan(0);
      expect(placeholders(zhVal), `placeholder mismatch at ${key}`).toEqual(
        placeholders(enVal),
      );
    }
  });
});
