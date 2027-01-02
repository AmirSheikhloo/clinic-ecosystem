/**
 * Reference-counted scroll lock for modal surfaces. Preserve the underlying
 * body's width while releasing the viewport gutter so a backdrop can paint it.
 */
let locks = 0;

export function lockPageScroll(): () => void {
  const root = document.documentElement;
  if (locks === 0) {
    const { left, right } = document.body.getBoundingClientRect();
    root.style.setProperty("--ds-locked-gutter-left", `${Math.max(0, left)}px`);
    root.style.setProperty("--ds-locked-gutter-right", `${Math.max(0, window.innerWidth - right)}px`);
    root.dataset.scrollLocked = "true";
  }
  locks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    locks -= 1;
    if (locks === 0) {
      delete root.dataset.scrollLocked;
      root.style.removeProperty("--ds-locked-gutter-left");
      root.style.removeProperty("--ds-locked-gutter-right");
    }
  };
}
