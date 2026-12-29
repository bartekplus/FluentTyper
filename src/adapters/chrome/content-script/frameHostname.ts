function webOriginHostname(origin: string | undefined): string {
  if (!origin) return "";
  try {
    const url = new URL(origin);
    return url.protocol === "http:" || url.protocol === "https:" ? url.hostname : "";
  } catch {
    return "";
  }
}

/** Inherited canvases and pop-out windows use their creator's site settings and runtime identity. */
export function frameHostname(view: Window = window): string {
  let current: Window | null = view;
  const visited = new Set<Window>();
  for (let depth = 0; depth < 8 && current && !visited.has(current); depth++) {
    visited.add(current);
    try {
      if (current.location.hostname) return current.location.hostname;
      if (current.location.protocol === "blob:") {
        const blobHost = webOriginHostname(current.location.origin);
        if (blobHost) return blobHost;
      }
      const inheritedHost = webOriginHostname(current.origin);
      if (inheritedHost) return inheritedHost;
      const creatorWindow: unknown = (current as { opener?: unknown }).opener;
      const next: Window | null =
        current.parent && current.parent !== current
          ? current.parent
          : creatorWindow && typeof creatorWindow === "object"
            ? (creatorWindow as Window)
            : null;
      if (!next || next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return "";
}
