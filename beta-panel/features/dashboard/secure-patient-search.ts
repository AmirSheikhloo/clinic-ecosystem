import { apiJson } from "@/lib/api";
import { normalizeInputDigits } from "@/lib/format/digits";

const PERSIAN_ARABIC = /[يىك]/g;
const YE_KAF: Record<string, string> = { ي: "ی", ى: "ی", ك: "ک" };

export function normalizeNameQuery(raw: string): string {
  return normalizeInputDigits(raw)
    .replace(PERSIAN_ARABIC, (ch) => YE_KAF[ch] ?? ch)
    .trim()
    .replace(/\s+/g, " ");
}

/** Iranian national ID: exactly 10 digits with checksum. */
export function completeNationalId(raw: string): string | null {
  const digits = normalizeInputDigits(raw).replace(/\D/g, "");
  if (digits.length !== 10) return null;
  if (/^(\d)\1{9}$/.test(digits)) return null;
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(digits[i]) * (10 - i);
  const rem = sum % 11;
  const check = Number(digits[9]);
  const ok = rem < 2 ? check === rem : check === 11 - rem;
  return ok ? digits : null;
}

/** Complete IR mobile that normalizes to E.164. */
export function completeMobile(raw: string): string | null {
  const digits = normalizeInputDigits(raw).replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("09")) return digits;
  if (digits.length === 10 && digits.startsWith("9")) return `0${digits}`;
  if (digits.length === 12 && digits.startsWith("98")) return `0${digits.slice(2)}`;
  return null;
}

type IdentifierLookup = {
  found?: boolean;
  patient_profile_id?: string | null;
};

type PhoneLookup = {
  items?: { patient_profile_id?: string }[];
};

/**
 * Resolve quick-search / advanced NID+phone to UUID patient ids via POST HMAC lookups.
 * Never put raw NID/phone into the dashboard day GET query string.
 */
export async function resolvePatientIdsForDashboard(input: {
  quickSearch: string;
  nationalId: string;
  phone: string;
  signal?: AbortSignal;
}): Promise<{ nameQ?: string; patientIds?: string[]; empty: boolean }> {
  const ids: string[] = [];
  let constrained = false;

  async function mergeNid(value: string) {
    const nid = completeNationalId(value);
    if (!nid) {
      constrained = true;
      ids.length = 0;
      return;
    }
    const result = await apiJson<IdentifierLookup>("/api/patients/lookup/identifier", {
      method: "POST",
      body: { id_type: "IR_NATIONAL_ID", value: nid },
      signal: input.signal,
      fallbackMessage: "جستجوی کد ملی ناموفق بود",
    });
    constrained = true;
    if (!result.ok || !result.data.found || !result.data.patient_profile_id) {
      ids.length = 0;
      return;
    }
    if (ids.length === 0) ids.push(result.data.patient_profile_id);
    else {
      const allowed = new Set(ids);
      ids.length = 0;
      if (allowed.has(result.data.patient_profile_id)) ids.push(result.data.patient_profile_id);
    }
  }

  async function mergePhone(value: string) {
    const phone = completeMobile(value);
    if (!phone) {
      constrained = true;
      ids.length = 0;
      return;
    }
    const result = await apiJson<PhoneLookup>("/api/patients/lookup/phone", {
      method: "POST",
      body: { phone },
      signal: input.signal,
      fallbackMessage: "جستجوی شماره تماس ناموفق بود",
    });
    constrained = true;
    const found = (result.ok ? result.data.items : [])
      ?.map((x) => x.patient_profile_id)
      .filter((x): x is string => Boolean(x)) ?? [];
    if (found.length === 0) {
      ids.length = 0;
      return;
    }
    if (ids.length === 0) ids.push(...found);
    else {
      const allowed = new Set(ids);
      const next = found.filter((id) => allowed.has(id));
      ids.length = 0;
      ids.push(...next);
    }
  }

  if (input.nationalId.trim()) await mergeNid(input.nationalId);
  if (constrained && ids.length === 0) return { empty: true };
  if (input.phone.trim()) await mergePhone(input.phone);
  if (constrained && ids.length === 0) return { empty: true };

  const quick = normalizeNameQuery(input.quickSearch);
  let nameQ: string | undefined;
  if (quick) {
    const nid = completeNationalId(quick);
    const phone = nid ? null : completeMobile(quick);
    if (nid) {
      await mergeNid(nid);
      if (ids.length === 0) return { empty: true };
    } else if (phone) {
      await mergePhone(phone);
      if (ids.length === 0) return { empty: true };
    } else if (quick.length >= 2) {
      nameQ = quick;
    }
  }

  return {
    empty: false,
    nameQ,
    patientIds: constrained || ids.length > 0 ? ids : undefined,
  };
}
