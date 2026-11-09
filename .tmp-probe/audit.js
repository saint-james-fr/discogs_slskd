// Throwaway: injected into the running app to measure layout defects per route per viewport.
window.__audit = () => {
  const out = { overflowX: null, offenders: [], clipped: [], smallTargets: [], contrast: [] };

  const doc = document.documentElement;
  const main = document.querySelector(".main");
  out.overflowX = {
    doc: doc.scrollWidth - doc.clientWidth,
    main: main ? main.scrollWidth - main.clientWidth : null,
    innerWidth: window.innerWidth,
  };

  const describe = (el) => {
    const cls = typeof el.className === "string" ? el.className : "";
    return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${cls ? "." + cls.trim().split(/\s+/).join(".") : ""}`;
  };

  // Elements whose box pokes past the viewport.
  for (const el of document.querySelectorAll("body *")) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (r.right > window.innerWidth + 1 || r.left < -1) {
      out.offenders.push({ el: describe(el), left: Math.round(r.left), right: Math.round(r.right), text: el.textContent.trim().slice(0, 40) });
    }
  }

  // Text clipped by its own box (overflow hidden with no ellipsis, or content taller than box).
  for (const el of document.querySelectorAll("body *")) {
    if (el.children.length > 0) continue;
    const style = getComputedStyle(el);
    if (style.overflow === "visible" && style.overflowX === "visible") continue;
    if (el.scrollWidth > el.clientWidth + 1 && style.textOverflow !== "ellipsis") {
      out.clipped.push({ el: describe(el), scrollW: el.scrollWidth, clientW: el.clientWidth, text: el.textContent.trim().slice(0, 50) });
    }
    if (el.scrollHeight > el.clientHeight + 1 && style.overflowY !== "visible" && style.overflowY !== "auto" && style.overflowY !== "scroll") {
      out.clipped.push({ el: describe(el), scrollH: el.scrollHeight, clientH: el.clientHeight, text: el.textContent.trim().slice(0, 50) });
    }
  }

  // Touch targets under 32px on coarse layouts.
  if (window.innerWidth <= 480) {
    for (const el of document.querySelectorAll("button, a[href], input, select")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 32) {
        out.smallTargets.push({ el: describe(el), h: Math.round(r.height), text: el.textContent.trim().slice(0, 30) });
      }
    }
  }

  const dedupe = (list, key) => {
    const seen = new Set();
    return list.filter((item) => {
      const k = key(item);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  out.offenders = dedupe(out.offenders, (o) => o.el).slice(0, 15);
  out.clipped = dedupe(out.clipped, (o) => o.el + o.text).slice(0, 15);
  out.smallTargets = dedupe(out.smallTargets, (o) => o.el + o.text).slice(0, 15);
  return out;
};
