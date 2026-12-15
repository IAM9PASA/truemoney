import { Elysia } from "elysia";
import { timingSafeEqual } from "node:crypto";
import { classify, extractCode, redact, unknownReply, rejectedReply, type RedeemReply, type SdkResultLike } from "./outcome";

export type Redeemer = (phone: string, voucherUrl: string) => Promise<SdkResultLike>;

export interface AppOptions {
    redeem: Redeemer;
    /** shared secret callers send in x-api-key (or Authorization: Bearer) */
    apiKey: string;
    /** how long a definitive answer is remembered so a retry gets the same answer (ms) */
    cacheMs?: number;
}

const PHONE_RE = /^0\d{9}$/;
const MAX_CACHE = 2000;

function keyMatches(given: string | null, expected: string): boolean {
    if (!given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp({ redeem, apiKey, cacheMs = 60 * 60 * 1000 }: AppOptions) {
    // one TrueMoney call per voucher at a time: concurrent identical requests share the same promise
    const inflight = new Map<string, Promise<RedeemReply>>();
    // Remember definitive answers. If TrueMoney paid out but our reply was lost, the caller's retry
    // would otherwise see "voucher already used" and wrongly fail an order whose money arrived.
    const done = new Map<string, { at: number; reply: RedeemReply }>();

    function remember(key: string, reply: RedeemReply) {
        if (reply.outcome === "unknown") return; // never pin an uncertain answer
        if (done.size >= MAX_CACHE) done.delete(done.keys().next().value as string);
        done.set(key, { at: Date.now(), reply });
    }

    return new Elysia()
        // no CORS on purpose: this is a server-to-server API, a browser must never call it
        .onError(({ code }) => {
            if (code === "PARSE") return rejectedReply("INVALID_INPUT", "ข้อมูลที่ส่งมาไม่ใช่ JSON");
        })

        .get("/", () => "voucher api working")

        .post("/redeem", async ({ request, body, set }) => {
            const auth = request.headers.get("x-api-key") ?? request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
            if (!keyMatches(auth, apiKey)) {
                set.status = 401;
                return rejectedReply("UNAUTHORIZED", "Invalid API Key");
            }

            const { phone_number, voucher_url } = (body ?? {}) as { phone_number?: unknown; voucher_url?: unknown };
            if (typeof phone_number !== "string" || typeof voucher_url !== "string" || !phone_number || !voucher_url) {
                set.status = 400;
                return rejectedReply("INVALID_INPUT", "กรุณาระบุเบอร์โทรศัพท์และลิงก์คูปอง");
            }
            const code = extractCode(voucher_url);
            if (!PHONE_RE.test(phone_number) || !code) {
                set.status = 400;
                return rejectedReply("INVALID_INPUT");
            }

            const key = `${code}:${phone_number}`;
            const hit = done.get(key);
            if (hit && Date.now() - hit.at < cacheMs) return hit.reply;
            if (hit) done.delete(key);

            let pending = inflight.get(key);
            if (!pending) {
                pending = (async (): Promise<RedeemReply> => {
                    try {
                        const reply = classify(await redeem(phone_number, `https://gift.truemoney.com/campaign/?v=${code}`));
                        if (reply.outcome !== "success") console.warn(`[redeem] ${reply.outcome} ${reply.code}`);
                        remember(key, reply);
                        return reply;
                    } catch (error) {
                        // never echo raw error text: it can carry voucher codes or internals
                        console.error("[redeem] error", redact(error instanceof Error ? error.message : String(error)));
                        return unknownReply("INTERNAL_ERROR", "ระบบขัดข้อง ไม่สามารถยืนยันสถานะซองได้");
                    } finally {
                        inflight.delete(key);
                    }
                })();
                inflight.set(key, pending);
            }
            return pending;
        });
}
