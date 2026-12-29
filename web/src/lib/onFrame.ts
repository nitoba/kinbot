/** `run` on the next frame, however many times it is asked for before it: what a scroll reads makes the browser lay the page out. */
export function onFrame(run: () => void): () => void {
  let waiting = false;
  return () => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(() => {
      waiting = false;
      run();
    });
  };
}
