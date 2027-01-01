const pending = new WeakMap();

// Only the newest request for a region may clear its loading state.
export function beginLoading(element, shape = 'line') {
  if (!element?.setAttribute || !element.removeAttribute) return () => {};
  pending.get(element)?.();
  element.setAttribute('aria-busy', 'true');
  const timer = setTimeout(() => element.setAttribute('data-skeleton', shape), 150);
  const finish = () => {
    if (pending.get(element) !== finish) return;
    clearTimeout(timer);
    element.removeAttribute('data-skeleton');
    element.removeAttribute('aria-busy');
    pending.delete(element);
  };
  pending.set(element, finish);
  return finish;
}

export function watchProductPhotos(doc) {
  const frames = '.showcase-img-wrap, .story-photo-wrap, .quick-view-media, .card-media, .cart-item-thumb';
  function update(img) {
    const frame = img?.parentElement;
    if (!frame?.matches?.(frames) || img.tagName !== 'IMG') return;
    frame.classList.toggle('photo-loading', !img.complete);
    frame.classList.toggle('photo-unavailable', img.complete && !img.naturalWidth);
  }
  const settled = event => update(event.target);
  doc.addEventListener('error', settled, true);
  doc.addEventListener('load', settled, true);
  for (const img of Array.from(doc.images || [])) update(img);
  if (typeof MutationObserver !== 'function') return;

  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      if (change.type === 'attributes') update(change.target);
      for (const node of change.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.tagName === 'IMG') update(node);
        else node.querySelectorAll('img').forEach(update);
      }
    }
  });
  for (const id of ['hero-showcase-img','story-preview-img','qv-img','product-grid','drawer-items']) {
    const node = doc.getElementById(id);
    if (node) observer.observe(node,{subtree:true,childList:true,attributeFilter:['src','srcset']});
  }
}
