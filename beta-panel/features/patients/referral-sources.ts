export const referralSources = [
  { value: "", label: "نامشخص" },
  { value: "DIRECT", label: "مراجعهٔ مستقیم" },
  { value: "PATIENT_RECOMMENDATION", label: "پیشنهاد آشنایان یا بیماران" },
  { value: "PROFESSIONAL_REFERRAL", label: "ارجاع از مرکز یا همکار درمانی" },
  { value: "WEB_SEARCH", label: "جستجو یا وب‌سایت" },
  { value: "SOCIAL", label: "شبکه‌های اجتماعی" },
  { value: "OTHER", label: "سایر" },
];

export function referralSourceLabel(code: string | null) {
  return referralSources.find(source => source.value === (code ?? ""))?.label ?? "نامشخص";
}
