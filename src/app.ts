import { Elysia } from "elysia";
import { timingSafeEqual } from "node:crypto";
import { classify, extractCode, redact, unknownReply, rejectedReply, type SdkResultLike } from "./outcome";

export type Redeemer = (phone: string, voucherUrl: string) => Promise<SdkResultLike>;

export interface AppOptions {
    redeem: Redeemer;
    /** shared secret callers send in x-api-key (or Authorization: Bearer) */
    apiKey: string;
    /** hard cap for one redeem (the SDK can make two TrueMoney calls). Keep it below the caller's own timeout. */
    budgetMs?: number;
}

const PHONE_RE = /^0\d{9}$/;

function keyMatches(given: string | null, expected: string): boolean {
    if (!given) return false;
    const a = Buffer.from(given);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp({ redeem, apiKey, budgetMs = 30_000 }: AppOptions) {
    // One TrueMoney call per voucher at a time. A concurrent duplicate gets "unknown" and is never credited:
    // handing it the first caller's success would credit the same money twice. There is deliberately no answer
    // cache either, for the same reason (a replayed success is free points for the next caller).
    const inflight = new Set<string>();

    return new Elysia()
        // no CORS on purpose: this is a server-to-server API, a browser must never call it
        .onError(({ code }) => {
            if (code === "PARSE") return rejectedReply("INVALID_INPUT", "ข้อมูลที่ส่งมาไม่ใช่ JSON");
        })

        .get("/", () => "voucher api working")
        // for uptime monitors (Uptime Kuma). No auth and no TrueMoney call: it only says the process is up.
        .get("/health", () => ({ status: "ok" }))

        .post("/redeem", async ({ request, body, set }) => {
            const auth = request.headers.get("x-api-key") ?? request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
            if (!keyMatches(auth, apiKey)) {
                set.status = 401;
                // not "rejected": a key mismatch is OUR configuration problem, it must not burn the buyer's voucher
                return unknownReply("UNAUTHORIZED", "Invalid API Key");
            }

            const { phone_number, voucher_url } = (body ?? {}) as { phone_number?: unknown; voucher_url?: unknown };
            if (typeof phone_number !== "string" || typeof voucher_url !== "string" || !phone_number || !voucher_url) {
                set.status = 400;
                return rejectedReply("INVALID_INPUT", "กรุณาระบุเบอร์โทรศัพท์และลิงก์คูปอง");
            }
            if (!PHONE_RE.test(phone_number)) {
                set.status = 400;
                return unknownReply("INVALID_PHONE", "เบอร์ปลายทางของร้านไม่ถูกต้อง");
            }
            const code = extractCode(voucher_url);
            if (!code) {
                set.status = 400;
                return rejectedReply("INVALID_INPUT", "ลิงก์ซองไม่ถูกต้อง");
            }

            if (inflight.has(code)) return unknownReply("DUPLICATE_IN_FLIGHT", "ซองนี้กำลังถูกดำเนินการอยู่");
            inflight.add(code);
            try {
                const result = await Promise.race([
                    redeem(phone_number, `https://gift.truemoney.com/campaign/?v=${code}`),
                    new Promise<never>((_, rej) => setTimeout(() => rej(new Error("budget exceeded")), budgetMs)),
                ]);
                const reply = classify(result);
                if (reply.outcome !== "success") console.warn(`[redeem] ${reply.outcome} ${reply.code}`);
                return reply;
            } catch (error) {
                // never echo raw error text: it can carry voucher codes or internals
                console.error("[redeem] error", redact(error instanceof Error ? error.message : String(error)));
                return unknownReply("INTERNAL_ERROR", "ระบบขัดข้อง ไม่สามารถยืนยันสถานะซองได้");
            } finally {
                inflight.delete(code);
            }
        });
}
