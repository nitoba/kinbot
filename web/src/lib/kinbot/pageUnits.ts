// The text size is a zoom of the whole page (`--kin-zoom`, themes.css). What the browser measures (a rect, a pointer, the
// window) is in the screen's pixels; what a style sets, and `offsetWidth`, is in the page's. Anything placed by a measure
// goes through here, or at the larger sizes it lands past the edge of the screen.

type Sides = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/** The screen's pixels in one of the page's: 1 at the normal text size, and in a browser that measures in the page's own. */
export const pageZoom = () => (document.documentElement as { currentCSSZoom?: number }).currentCSSZoom || 1;

export function pageRect(rect: Sides): Sides {
  const zoom = pageZoom();
  if (zoom === 1) return rect;
  return {
    left: rect.left / zoom,
    top: rect.top / zoom,
    right: rect.right / zoom,
    bottom: rect.bottom / zoom,
    width: rect.width / zoom,
    height: rect.height / zoom,
  };
}

export const pagePoint = ({ x, y }: { x: number; y: number }) => ({ x: x / pageZoom(), y: y / pageZoom() });

export const pageWindow = () => ({ width: window.innerWidth / pageZoom(), height: window.innerHeight / pageZoom() });

/** What is in sight of the page, the keyboard left out; the whole window where the browser doesn't say. */
export function pageInSight() {
  const zoom = pageZoom();
  const view = window.visualViewport;
  return {
    left: (view?.offsetLeft ?? 0) / zoom,
    top: (view?.offsetTop ?? 0) / zoom,
    width: (view?.width ?? window.innerWidth) / zoom,
    height: (view?.height ?? window.innerHeight) / zoom,
  };
}
