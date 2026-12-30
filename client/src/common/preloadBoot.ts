// Start only after the shell has dispatched the chosen version and locale.
// In particular, Vite may have requested the packet list through the version
// already. Reuse its links even if their hrefs were absolute.
export function warmBoot(doc: Document) {
  const hints = doc.querySelector<HTMLTemplateElement>('template#mu-boot');
  if (!hints) return;
  const existing = new Set(Array.from(doc.querySelectorAll('link'), link => link.href));
  // Import into the live document so relative hrefs use its base URL.
  const links = doc.importNode(hints.content, true);
  links.querySelectorAll('link').forEach(link => {
    if (existing.has(link.href)) link.remove();
  });
  doc.head.append(links);
  hints.remove();
}
