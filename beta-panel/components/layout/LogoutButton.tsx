"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/feedback/Toast";
import { Icon } from "@/components/ui/Icon";
import { apiFetch, formatApiError, type ApiErrorBody } from "@/lib/client";
import { clearQueryCache } from "@/lib/query-cache";

type Props = {
  className?: string;
  testId?: string;
  collapsed?: boolean;
  onDone?: () => void;
};

/** Shared logout control for sidebar and mobile drawer. */
export function LogoutButton({
  className = "ds-logout-sidebar",
  testId = "logout-button",
  collapsed = false,
  onDone,
}: Props) {
  const router = useRouter();
  const toast = useToast();
  const [loggingOut, setLoggingOut] = useState(false);

  async function logout() {
    if (loggingOut) return;
    const dirty = typeof window !== "undefined" && window.sessionStorage.getItem("clinic.draft.dirty") === "1";
    if (dirty && !window.confirm("پیش‌نویس ذخیره‌نشده دارید. خروج باعث از دست رفتن آن می‌شود. ادامه می‌دهید؟")) {
      return;
    }
    setLoggingOut(true);
    try {
      const response = await apiFetch("/api/auth/logout", { method: "POST", csrf: true });
      if (!response.ok) {
        const data = (await response.json().catch(() => ({}))) as ApiErrorBody;
        toast.failure(formatApiError(data, "خروج ناموفق بود — نشست هنوز فعال است"));
        return;
      }
      clearQueryCache();
      toast.setScope(null);
      window.sessionStorage.removeItem("clinic.draft.dirty");
      onDone?.();
      router.replace("/login");
    } catch {
      toast.failure("ارتباط برای خروج برقرار نشد — نشست هنوز فعال است");
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <button
      type="button"
      className={className}
      data-testid={testId}
      aria-label="خروج از حساب"
      disabled={loggingOut}
      onClick={() => void logout()}
    >
      <Icon name="logout" size="sm" />
      {collapsed ? null : <span>{loggingOut ? "خروج…" : "خروج"}</span>}
    </button>
  );
}
