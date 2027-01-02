import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ToastProvider, useToast } from "@/components/feedback/Toast";
import { Dialog } from "@/components/ui/Dialog";

function FeedbackWorkspace() {
  const toast = useToast();
  const [drawer, setDrawer] = useState(false);
  const [modal, setModal] = useState(false);
  const [acted, setActed] = useState("");
  const [caption, setCaption] = useState("دراور آزمایش اعلان");
  const [deep, setDeep] = useState(false);
  const [complete, setComplete] = useState<(() => void) | null>(null);
  const [nested, setNested] = useState(false);

  function defer(outcome: "ok" | "denied" | "unknown") {
    const feedback = toast.capture();
    setComplete(() => () => {
      if (outcome === "ok") feedback.success("نتیجهٔ قطعی دراور ثبت شد");
      else feedback.failureAfterClose(outcome === "unknown");
      setComplete(null);
    });
  }

  function burst() {
    for (let index = 1; index <= 6; index += 1) {
      toast.notify("danger", `اعلان ماندگار ${index}`, { dedupeKey: `fixture:${index}` });
    }
    toast.notify("danger", "اعلان ماندگار 2", { dedupeKey: "fixture:2" });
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
      <button onClick={() => toast.notify("info", "پیام صفحه", { pageOrigin: true })}>ارسال اعلان صفحه</button>
      <button onClick={() => {setCaption("دراور دوم");setDrawer(true);}}>باز کردن دراور دوم</button>
      <button onClick={() => complete?.()}>آزاد کردن پاسخ</button>
      <button onClick={() => {toast.setScope("other");complete?.();}}>تغییر محدوده و آزاد کردن پاسخ</button>
      <button onClick={() => toast.setRoute("/another")}>تغییر مسیر</button>
      <button onClick={() => toast.notify("info", "فیلتر آزمایشی پاک شد. برای مشاهدهٔ نتایج قبلی، همین ترکیب فیلترها را بازگردانید.", {
        timedUndo: true, pageOrigin: true, action: { label: "بازگردانی آزمایشی", run: () => setActed("بازگردانی شد") },
      })}>آزمایش بازگردانی صفحه</button>
      <div style={{ height: "24vh" }} />
      <Dialog open={drawer} title={caption} placement="drawer" testId="feedback-drawer"
        onClose={() => setDrawer(false)} footer={<button type="button" onClick={() => setActed("پایان")}>اقدام ثابت پایین</button>}>
        <button className="ds-btn" onClick={() => setModal(true)}>باز کردن پنجره</button>
        <button onClick={() => toast.notify("info", "نتیجهٔ دراور")}>ارسال اعلان دراور</button>
        <button onClick={() => {defer("ok");setDrawer(false);}}>ارسال و بستن دراور</button>
        <button onClick={() => {defer("denied");setDrawer(false);}}>رد درخواست پس از بستن</button>
        <button onClick={() => {defer("unknown");setDrawer(false);}}>نتیجه نامشخص پس از بستن</button>
        <button onClick={() => toast.notify("info", "اقدام بافتی دراور", { action: { label: "اقدام دراور", run: () => setActed("دراور") } })}>ارسال اقدام دراور</button>
        <div style={{ minHeight: "80vh" }}>محتوای دراور</div>
        <button type="button" onClick={() => setActed("انتهای بدنه")}>آخرین اقدام بدنه</button>
        <Dialog open={modal} title="پنجرهٔ آزمایش اعلان" testId="feedback-modal" onClose={() => setModal(false)}>
          <button className="ds-btn" onClick={burst}>ارسال مجموعه اعلان</button>
          <button className="ds-btn" onClick={() => {
            toast.notify("danger", "خطای قابل پیگیری", { dedupeKey: "fixture:retry" });
            toast.success("عملیات ذخیره شد");
          }}>ارسال موفقیت و خطا</button>
          <div className="my-3" data-testid="feedback-marker" onDoubleClick={() => setNested(true)}>محتوای پنجره</div>
          <Dialog open={nested} title="پنجرهٔ داخلی" testId="feedback-inner" onClose={() => setNested(false)}>
            <button onClick={() => toast.notify("warning", "نتیجهٔ پنجرهٔ داخلی")}>ارسال اعلان داخلی</button>
            <button onClick={() => setDeep(true)}>نمایش متن بلند</button>
            {deep ? <p>{"متن بلند فارسی برای بررسی خط‌های دراور. ".repeat(20)}</p> : null}
          </Dialog>
        </Dialog>
      </Dialog>
    </main>
  );
}

createRoot(document.getElementById("feedback-fixture")!).render(
  <ToastProvider><FeedbackWorkspace /></ToastProvider>,
);
