// The public catalog may attach a multi-megabyte original to a 40px card.
// Only thumbnails are eligible for prefetch. Details can request the original.
export function createCatalogImage({ useEffect, useRef, useState }, remote) {
  const images = new Map();
  return function useCatalogImage(item, detail = false) {
    const node = useRef(null);
    const { id, version, digest, artwork } = item;
    const small = artwork?.asset?.bytes > 0 && artwork.asset.bytes <= 32 * 1024;
    const key = artwork?.available && (small || detail)
      ? artwork.asset?.sha256 || artwork.sha256 || id + ':' + (digest || version) : '';
    const [image, setImage] = useState(null);
    useEffect(() => {
      if (!key || !remote.templateAvatar) return;
      let active = true;
      function load() {
        if (!active) return;
        let pending = images.get(key);
        if (!pending) {
          pending = remote.templateAvatar({ id, version, digest }).catch(() => null);
          images.set(key, pending);
          pending.then(url => { if (!url || !small) images.delete(key); });
        }
        pending.then(url => { if (active && url) setImage({ key, url }); });
      }
      let observer;
      if (detail || images.has(key)) load();
      else if (node.current) {
        observer = new IntersectionObserver(entries => {
          if (!entries.some(entry => entry.isIntersecting)) return;
          observer.disconnect();
          load();
        }, { rootMargin: '900px 0px' });
        observer.observe(node.current);
      }
      return () => { active = false; observer?.disconnect(); };
    }, [id, version, digest, key, small, detail]);
    return { node, url: key && image?.key === key ? image.url : '' };
  };
}
