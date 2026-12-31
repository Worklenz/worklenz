import { randomBytes } from "crypto";
import { promises as dns } from "dns";
import { domainToASCII } from "url";
import db from "../config/db";

/** DNS label the admin publishes the challenge under, so apex TXT records (SPF, mail) are untouched. */
export const DNS_CHALLENGE_LABEL = "_worklenz-challenge";
export const DNS_VALUE_PREFIX = "worklenz-verification=";

const DOMAIN_PATTERN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
// Common two-level public suffixes (co.uk, com.au, ...): nobody can own these.
const PUBLIC_SUFFIX_PATTERN = /^(co|com|org|net|gov|edu|ac|or|ne|go)\.[a-z]{2}$/;

/** Lowercase ASCII (punycode) form of a domain, or null when it is not a plausible hostname. */
export function normalizeDomain(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim().toLowerCase().replace(/^@/, "").replace(/\.$/, "");
  if (!trimmed || /[\s/:@]/.test(trimmed)) return null;
  const ascii = domainToASCII(trimmed);
  if (!ascii || !DOMAIN_PATTERN.test(ascii)) return null;
  return ascii;
}

/** The part of an email after the last @, normalized the same way as domains. */
export function emailDomain(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const at = email.lastIndexOf("@");
  return at > 0 ? normalizeDomain(email.slice(at + 1)) : null;
}

export type DomainClaimability = { ok: true } | { ok: false; reason: "INVALID" | "PUBLIC_PROVIDER" | "PUBLIC_SUFFIX" };

/** Whether an organization may claim the domain at all (before anyone else's claim is considered). */
export async function checkDomainClaimable(domain: string): Promise<DomainClaimability> {
  if (!DOMAIN_PATTERN.test(domain)) return { ok: false, reason: "INVALID" };
  if (PUBLIC_SUFFIX_PATTERN.test(domain)) return { ok: false, reason: "PUBLIC_SUFFIX" };
  const result = await db.query("SELECT 1 FROM non_claimable_email_domains WHERE domain = $1 LIMIT 1;", [domain]);
  return result.rowCount ? { ok: false, reason: "PUBLIC_PROVIDER" } : { ok: true };
}

export function createDomainChallengeToken(): string {
  return randomBytes(16).toString("hex");
}

export function dnsChallengeRecord(domain: string, token: string): { name: string; type: "TXT"; value: string } {
  return { name: `${DNS_CHALLENGE_LABEL}.${domain}`, type: "TXT", value: `${DNS_VALUE_PREFIX}${token}` };
}

/** Resolver answers that conclusively mean the record is not published. */
const RECORD_ABSENT_CODES = ["ENOTFOUND", "ENODATA"];

/**
 * True when any TXT record (chunks joined) at the challenge name equals the expected value, false
 * when the record is not there. Throws when the lookup itself failed (timeout, SERVFAIL, ...), since
 * that says nothing about whether the record exists.
 */
export async function checkDnsChallenge(domain: string, token: string, timeoutMs = 5000): Promise<boolean> {
  const record = dnsChallengeRecord(domain, token);
  const resolver = new dns.Resolver({ timeout: timeoutMs, tries: 2 });
  try {
    const records = await resolver.resolveTxt(record.name);
    return records.some(chunks => chunks.join("").trim() === record.value);
  } catch (error) {
    if (RECORD_ABSENT_CODES.includes((error as { code?: string }).code ?? "")) return false;
    throw error;
  }
}
