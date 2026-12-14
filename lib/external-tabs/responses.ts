import "server-only";

const privateHeaders = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};

export function missingExternalTab() {
  return new Response("External tab unavailable", { status: 404, headers: privateHeaders });
}

export function openExternalTab(destination: URL) {
  return new Response(null, {
    status: 302, headers: { ...privateHeaders, Location: destination.href },
  });
}

const attribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
  .replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function frameExternalTab(destination: URL, label: string) {
  const title = attribute(label);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>html,body{margin:0;height:100%}iframe{display:block;height:100%;width:100%;border:0}</style></head>
<body><iframe src="${attribute(destination.href)}" title="${title}" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe></body></html>`;
  return new Response(html, {
    headers: {
      ...privateHeaders,
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; frame-src ${destination.origin}; frame-ancestors 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`,
      "X-Frame-Options": "SAMEORIGIN",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), fullscreen=()",
    },
  });
}
