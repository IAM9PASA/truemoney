import { test, expect } from "bun:test";
import { createApp } from "../src/app";
import { classify, extractCode, redact } from "../src/outcome";

const KEY = "test-key-1234567890";
const ticket = (amount: string) => ({ success: true, code: "SUCCESS", data: { raw: { my_ticket: { full_name: "Somchai", amount_baht: amount } } } });
const URL = "https://gift.truemoney.com/campaign/?v=ABCDEFGHIJ1234567890";

function call(app: ReturnType<typeof createApp>, body: unknown, key: string | null = KEY) {
    return app.handle(
        new Request("http://localhost/redeem", {
            method: "POST",
            headers: { "content-type": "application/json", ...(key ? { "x-api-key": key } : {}) },
            body: JSON.stringify(body),
        }),
    );
}

test("classify: success, definitive refusals, and everything uncertain", () => {
    expect(classify(ticket("50.00"))).toMatchObject({ success: true, outcome: "success", data: { amount: "50.00", name: "Somchai" } });
    expect(classify({ success: true, code: "SUCCESS", data: { raw: {} } })).toMatchObject({ outcome: "unknown", code: "MISSING_MY_TICKET" });
    expect(classify(ticket("0.00"))).toMatchObject({ outcome: "unknown" });
    expect(classify(ticket("abc"))).toMatchObject({ outcome: "unknown" });
    expect(classify({ success: false, code: "VOUCHER_EXPIRED" })).toMatchObject({ outcome: "rejected", code: "VOUCHER_EXPIRED", message: "ซองหมดอายุ" });
    expect(classify({ success: false, code: "MAINTENANCE" })).toMatchObject({ outcome: "rejected" });
    for (const code of ["TIMEOUT", "NETWORK_ERROR", "INVALID_RESPONSE", "INTERNAL_ERROR", "SOMETHING_NEW", "toString", "__proto__"]) {
        expect(classify({ success: false, code })).toMatchObject({ success: false, outcome: "unknown" });
    }
});

test("extractCode accepts a gift link or bare code only", () => {
    expect(extractCode(URL)).toBe("ABCDEFGHIJ1234567890");
    expect(extractCode(" ABCDEFGHIJ1234567890 ")).toBe("ABCDEFGHIJ1234567890");
    expect(extractCode("http://gift.truemoney.com/campaign/?v=ABCDEFGHIJ1234567890")).toBeNull();
    expect(extractCode("https://evil.example/campaign/?v=ABCDEFGHIJ1234567890")).toBeNull();
    expect(extractCode("short")).toBeNull();
});

test("redact hides codes and phone numbers", () => {
    const r = redact("v=ABCDEFGHIJ1234567890 phone 0812345678");
    expect(r).not.toContain("ABCDEFGH");
    expect(r).not.toContain("0812345678");
});

test("auth: missing or wrong key is 401 and never reaches TrueMoney", async () => {
    let calls = 0;
    const app = createApp({ apiKey: KEY, redeem: async () => (calls++, ticket("10.00")) });
    expect((await call(app, { phone_number: "0812345678", voucher_url: URL }, null)).status).toBe(401);
    expect((await call(app, { phone_number: "0812345678", voucher_url: URL }, "wrong-key-1234567890")).status).toBe(401);
    expect(calls).toBe(0);
    const ok = await call(app, { phone_number: "0812345678", voucher_url: URL });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ success: true, outcome: "success", data: { amount: "10.00" } });
});

test("input validation happens before any TrueMoney call", async () => {
    let calls = 0;
    const app = createApp({ apiKey: KEY, redeem: async () => (calls++, ticket("10.00")) });
    for (const body of [{}, { phone_number: "081", voucher_url: URL }, { phone_number: "0812345678", voucher_url: "https://evil.example/?v=ABCDEFGHIJ1234567890" }, { phone_number: 812345678, voucher_url: URL }]) {
        const res = await call(app, body);
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ success: false, outcome: "rejected", code: "INVALID_INPUT" });
    }
    expect(calls).toBe(0);
});

test("a thrown error becomes outcome unknown and leaks nothing", async () => {
    const app = createApp({ apiKey: KEY, redeem: async () => { throw new Error("boom ABCDEFGHIJ1234567890 secret"); } });
    const body: any = await (await call(app, { phone_number: "0812345678", voucher_url: URL })).json();
    expect(body).toMatchObject({ success: false, outcome: "unknown", code: "INTERNAL_ERROR" });
    expect(JSON.stringify(body)).not.toContain("boom");
});

test("same voucher in parallel hits TrueMoney once; a retry after success replays the success", async () => {
    let calls = 0;
    const app = createApp({
        apiKey: KEY,
        redeem: async () => {
            calls++;
            await new Promise((r) => setTimeout(r, 30));
            // TrueMoney's second answer would be "already used": the cache must hide it
            return calls === 1 ? ticket("25.00") : { success: false, code: "VOUCHER_OUT_OF_STOCK" };
        },
    });
    const req = { phone_number: "0812345678", voucher_url: URL };
    const [a, b] = await Promise.all([call(app, req), call(app, req)]);
    expect(await a.json()).toMatchObject({ outcome: "success" });
    expect(await b.json()).toMatchObject({ outcome: "success" });
    const retry: any = await (await call(app, req)).json();
    expect(retry).toMatchObject({ outcome: "success", data: { amount: "25.00" } });
    expect(calls).toBe(1);
});

test("an unknown answer is not cached, so a retry asks TrueMoney again", async () => {
    let calls = 0;
    const app = createApp({ apiKey: KEY, redeem: async () => (calls++, calls === 1 ? { success: false, code: "TIMEOUT" } : ticket("5.00")) });
    const req = { phone_number: "0812345678", voucher_url: URL };
    expect(await (await call(app, req)).json()).toMatchObject({ outcome: "unknown", code: "TIMEOUT" });
    expect(await (await call(app, req)).json()).toMatchObject({ outcome: "success" });
});

test("no CORS headers are sent", async () => {
    const app = createApp({ apiKey: KEY, redeem: async () => ticket("1.00") });
    const res = await app.handle(new Request("http://localhost/", { headers: { origin: "https://evil.example" } }));
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
});
