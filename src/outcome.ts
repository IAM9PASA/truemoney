// Maps a TrueMoney SDK result to the Street Town voucher contract:
//   outcome "success"  : the money landed in the destination wallet
//   outcome "rejected" : TrueMoney definitively refused, nothing was moved (safe to tell the buyer, safe to retry with another voucher)
//   outcome "unknown"  : we cannot tell (timeout, network, Cloudflare block, odd response). The voucher MAY have been
//                        redeemed, so the caller must hold the order for a human instead of failing it.
// Anything not listed as a definitive refusal is "unknown": the safe default.

export type Outcome = "success" | "rejected" | "unknown";

export interface RedeemReply {
    success: boolean;
    outcome: Outcome;
    code: string;
    message: string;
    data?: { name?: string; amount: string; ticket_id?: string };
}

// Only answers about the VOUCHER itself are definitive refusals. Anything that depends on our own wallet/config
// (target user, maintenance, bad destination) or on a possibly-completed redeem (TARGET_USER_REDEEMED means our wallet
// already got money from this voucher) is "unknown": Street Town then holds the order for a human instead of burning
// the buyer's voucher.
const REJECTED: Record<string, string> = {
    VOUCHER_NOT_FOUND: "ไม่พบซอง",
    VOUCHER_EXPIRED: "ซองหมดอายุ",
    VOUCHER_OUT_OF_STOCK: "ซองถูกใช้ไปแล้ว",
    CANNOT_GET_OWN_VOUCHER: "ไม่สามารถใช้ซองตัวเองได้",
    CONDITION_NOT_MET: "ไม่ตรงเงื่อนไข",
};

const UNKNOWN: Record<string, string> = {
    TIMEOUT: "การเชื่อมต่อหมดเวลา",
    NETWORK_ERROR: "เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ",
    INVALID_RESPONSE: "ตอบกลับจาก TrueMoney ไม่ถูกต้อง",
    INTERNAL_ERROR: "ระบบ TrueMoney ขัดข้อง",
    MAINTENANCE: "ระบบซองกำลังปิดปรับปรุง",
    TARGET_USER_REDEEMED: "บัญชีปลายทางเคยรับซองนี้แล้ว (ตรวจกระเป๋า TrueMoney)",
    TARGET_USER_NOT_FOUND: "ไม่พบบัญชีปลายทางของร้าน",
    TARGET_USER_STATUS_INACTIVE: "บัญชีปลายทางของร้านไม่พร้อมใช้งาน",
    INVALID_INPUT: "ข้อมูลที่ส่งไป TrueMoney ไม่ถูกต้อง",
    BAD_PARAM: "ข้อมูลที่ส่งไป TrueMoney ไม่ถูกต้อง",
};

export function unknownReply(code: string, message?: string): RedeemReply {
    return {
        success: false,
        outcome: "unknown",
        code,
        message: message ?? UNKNOWN[code] ?? "ไม่สามารถยืนยันสถานะซองได้",
    };
}

export function rejectedReply(code: string, message?: string): RedeemReply {
    return { success: false, outcome: "rejected", code, message: message ?? REJECTED[code] ?? "ซองไม่สามารถใช้งานได้" };
}

/** Shape of the SDK's redeemVoucher result that we rely on. */
export interface SdkResultLike {
    success: boolean;
    code: string;
    message?: string;
    data?: { raw?: { my_ticket?: Ticket | null; tickets?: Ticket[] } };
}
interface Ticket {
    full_name?: string;
    amount_baht?: string;
}

export function classify(result: SdkResultLike): RedeemReply {
    if (result.success) {
        const raw = result.data?.raw;
        const ticket = raw?.my_ticket; // never tickets[0]: that can be another person's ticket
        const amount = ticket?.amount_baht;
        // success without a ticket/amount: the redeem may have happened but we cannot prove how much
        if (!ticket || typeof amount !== "string" || !/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) {
            return unknownReply("MISSING_MY_TICKET", "ไม่พบข้อมูลผู้รับซองในผลลัพธ์");
        }
        return {
            success: true,
            outcome: "success",
            code: "SUCCESS",
            message: "รับเงินสำเร็จ",
            data: { name: ticket.full_name, amount },
        };
    }
    if (Object.prototype.hasOwnProperty.call(REJECTED, result.code)) return rejectedReply(result.code);
    return unknownReply(Object.prototype.hasOwnProperty.call(UNKNOWN, result.code) ? result.code : "UNCLASSIFIED");
}

const CODE_RE = /^[A-Za-z0-9]{10,64}$/;
const URL_RE = /^https:\/\/gift\.truemoney\.com\/campaign\/\?v=([A-Za-z0-9]{10,64})$/;

/** The voucher code from a gift link or a bare code, or null when the input is neither. */
export function extractCode(input: string): string | null {
    const v = input.trim();
    const m = v.match(URL_RE);
    if (m) return m[1];
    return CODE_RE.test(v) ? v : null;
}

/** Strip voucher codes and phone numbers before anything is logged. */
export function redact(text: string): string {
    return text.replace(/[A-Za-z0-9]{10,}/g, "[code]").replace(/0\d{9}/g, "[phone]");
}
