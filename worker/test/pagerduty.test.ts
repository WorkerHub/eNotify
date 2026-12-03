import { afterEach, describe, expect, it, vi } from "vitest";
import { sendPagerDuty } from "../src/services/notify/pagerduty";
import type { Env } from "../src/types";

const ENDPOINT = "https://events.pagerduty.com/v2/enqueue";

function makeEnv(): Env {
  return {} as Env;
}

function okResponse(): Response {
  return new Response("", { status: 202 });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function firstBody(fetchMock: ReturnType<typeof vi.fn>): Record<string, any> {
  const [url, init] = fetchMock.mock.calls[0] as unknown as [
    string,
    RequestInit,
  ];
  expect(url).toBe(ENDPOINT);
  return JSON.parse(String(init.body));
}

describe("sendPagerDuty", () => {
  it("posts the fixed Events API v2 endpoint with a trigger payload", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      {
        title: "Renewal due",
        body: "Your plan expires soon.",
        url: "https://enotify.example.com/items/1",
      },
      makeEnv(),
    );

    expect(result).toEqual({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });

    const payload = firstBody(fetchMock);
    expect(payload.routing_key).toBe("routing-key-123");
    expect(payload.event_action).toBe("trigger");
    expect(payload.payload.summary).toBe("Renewal due");
    expect(payload.payload.severity).toBe("critical");
    expect(payload.payload.source).toBe("eNotify");
    expect(payload.payload.custom_details).toEqual({
      body: "Your plan expires soon.",
      url: "https://enotify.example.com/items/1",
    });
    expect(payload.links).toEqual([
      { href: "https://enotify.example.com/items/1", text: "Open" },
    ]);
    expect(typeof payload.dedup_key).toBe("string");
    expect(typeof payload.payload.timestamp).toBe("string");
  });

  it("omits links and custom_details.url when message.url is empty", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      { title: "Title", body: "Body" },
      makeEnv(),
    );

    const payload = firstBody(fetchMock);
    expect(payload.payload.custom_details).toEqual({ body: "Body" });
    expect("url" in payload.payload.custom_details).toBe(false);
    expect("links" in payload).toBe(false);
  });

  it("escapes quotes, backslashes and newlines so the body round-trips", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    const title = 'Say "hi" \\ now';
    const body = 'line 1\nline 2 with "quotes" and \\backslash\\';

    await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      { title, body },
      makeEnv(),
    );

    const [, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(() => JSON.parse(String(init.body))).not.toThrow();

    const payload = JSON.parse(String(init.body));
    expect(payload.payload.summary).toBe(title);
    expect(payload.payload.custom_details.body).toBe(body);
  });

  it("derives a deterministic dedup_key from title, body and url", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      { title: "Same title", body: "Same body", url: "https://e.test/1" },
      makeEnv(),
    );
    await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      { title: "Same title", body: "Same body", url: "https://e.test/1" },
      makeEnv(),
    );

    const first = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    );
    const second = JSON.parse(
      String(
        (fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body,
      ),
    );
    expect(first.dedup_key).toBe(second.dedup_key);
    expect(first.dedup_key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes dedup_key when the title changes", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      { title: "Title A", body: "Body" },
      makeEnv(),
    );
    await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      { title: "Title B", body: "Body" },
      makeEnv(),
    );

    const first = JSON.parse(
      String(
        (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body,
      ),
    );
    const second = JSON.parse(
      String(
        (fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body,
      ),
    );
    expect(first.dedup_key).not.toBe(second.dedup_key);
  });

  it("truncates payload.summary to 1024 characters", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    const longTitle = "a".repeat(1500);
    await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      { title: longTitle, body: "Body" },
      makeEnv(),
    );

    const payload = firstBody(fetchMock);
    expect(payload.payload.summary).toHaveLength(1024);
    expect(payload.payload.summary).toBe("a".repeat(1024));
  });

  it("fails without fetching when routing_key is missing", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendPagerDuty(
      JSON.stringify({ routing_key: "" }),
      { title: "Title", body: "Body" },
      makeEnv(),
    );

    expect(result).toEqual({
      success: false,
      error: "PagerDuty routing key required",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports the status code and response text when PagerDuty rejects the event", async () => {
    const fetchMock = vi.fn(
      async () => new Response("Invalid routing key", { status: 400 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendPagerDuty(
      JSON.stringify({ routing_key: "bad-key" }),
      { title: "Title", body: "Body" },
      makeEnv(),
    );

    expect(result.success).toBe(false);
    expect(result.error).toContain("400");
    expect(result.error).toContain("Invalid routing key");
  });

  it("treats HTTP 202 as success", async () => {
    const fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);

    const result = await sendPagerDuty(
      JSON.stringify({ routing_key: "routing-key-123" }),
      { title: "Title", body: "Body" },
      makeEnv(),
    );

    expect(result).toEqual({ success: true });
  });
});
