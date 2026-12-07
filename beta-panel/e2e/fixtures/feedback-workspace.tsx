import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider, useToast } from "@/components/feedback/Toast";
import { Dialog } from "@/components/ui/Dialog";

function FeedbackWorkspace() {
  const toast = useToast();
  const [drawer, setDrawer] = useState(false);
  const [modal, setModal] = useState(false);
  const [acted, setActed] = useState("");

  function burst() {
    for (let index = 1; index <= 6; index += 1) {
      toast.failure(`اعلان ماندگار ${index}`);
    }
    toast.failure("اعلان ماندگار 2");
    toast.notify("warning", "بررسی نخست", {
      dedupeKey: "first-action", action: { label: "بررسی اول", run: () => setActed("اول") },
    });
    toast.notify("warning", "بررسی دوم", {
      dedupeKey: "second-action", action: { label: "بررسی دوم", run: () => setActed("دوم") },
    });
  }

  return (
    <main className="p-4" data-testid="feedback-background" style={{ minHeight: "140vh" }}>
      <button className="ds-btn" onClick={() => setDrawer(true)}>باز کردن دراور</button>
      <output>{acted}</output>
      <Dialog open={drawer} title="دراور آزمایش اعلان" placement="drawer" testId="feedback-drawer"
        onClose={() => setDrawer(false)}>
        <button className="ds-btn" onClick={() => setModal(true)}>باز کردن پنجره</button>
        <div style={{ minHeight: "80vh" }}>محتوای دراور</div>
        <Dialog open={modal} title="پنجرهٔ آزمایش اعلان" testId="feedback-modal" onClose={() => setModal(false)}>
          <button className="ds-btn" onClick={burst}>ارسال مجموعه اعلان</button>
          <button className="ds-btn" onClick={() => {
            toast.failure("خطای قابل پیگیری");
            toast.success("عملیات ذخیره شد");
          }}>ارسال موفقیت و خطا</button>
          <div className="my-3" data-testid="feedback-marker">محتوای پنجره</div>
        </Dialog>
      </Dialog>
    </main>
  );
}

createRoot(document.getElementById("feedback-fixture")!).render(
  <ToastProvider><FeedbackWorkspace /></ToastProvider>,
);
