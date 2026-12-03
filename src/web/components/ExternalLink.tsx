import type { ReactNode } from "react";
import { safeExternalUrl } from "../urls.ts";

/**
 * A link to a URL that came from the server. Rendered as a link only when the
 * URL is http(s); otherwise its children are shown as plain text. In the
 * desktop app the click is handed to the system browser by the native side.
 */
export function ExternalLink({ href, className, children, title }: { href: unknown; className?: string; children: ReactNode; title?: string }) {
  const url = safeExternalUrl(href);
  if (!url) return <span className={className} title={title}>{children}</span>;
  return (
    <a className={className} href={url} target="_blank" rel="noreferrer noopener" title={title}>
      {children}
    </a>
  );
}
