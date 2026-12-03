import type { ComponentProps } from "react";
import { safeExternalUrl } from "../urls.ts";

/**
 * A link to a URL that came from the server. Rendered as a link only when the
 * URL is http(s); otherwise its children are shown as plain text. In the
 * desktop app the click is handed to the system browser by the native side.
 * Extra props (and ref) are passed through, so it can be a Radix `asChild` target.
 */
export function ExternalLink({ href, children, ...rest }: Omit<ComponentProps<"a">, "href"> & { href: unknown }) {
  const url = safeExternalUrl(href);
  if (!url) {
    const { ref: _ref, target: _target, rel: _rel, ...spanProps } = rest;
    return <span {...(spanProps as ComponentProps<"span">)}>{children}</span>;
  }
  return (
    <a {...rest} href={url} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  );
}
