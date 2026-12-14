import "server-only";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
let activeRenders = 0;
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, nofollow",
};

export function privateDocumentError(message: string, status = 404) {
  return new Response(message, { status, headers });
}

function chromeExecutable() {
  return process.env.DOCUMENT_CHROME_PATH || (process.platform === "win32"
    ? [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter((value): value is string => !!value)
      .map((root) => join(root, "Google", "Chrome", "Application", "chrome.exe"))
    : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"])
    .find(existsSync);
}

export async function privateDocumentResponse(request: Request, filename: string, render: (nonce?: string) => string) {
  if (new URL(request.url).searchParams.get("download") !== "pdf") {
    const nonce = randomBytes(16).toString("base64");
    return new Response(render(nonce), { headers: { ...headers, "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'` } });
  }
  const executable = chromeExecutable();
  if (!executable) return privateDocumentError("PDF download requires Chrome or Chromium. Set DOCUMENT_CHROME_PATH, or use Print to save a PDF.", 503);
  if (activeRenders >= 2) return privateDocumentError("PDF rendering is busy. Retry in a few seconds.", 503);
  const root = resolve(tmpdir());
  let directory: string | undefined;
  activeRenders++;
  try {
    directory = await mkdtemp(join(root, "seed-document-"));
    const input = join(directory, "document.html");
    const output = join(directory, "document.pdf");
    const html = render().replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">`);
    await writeFile(input, html, { mode: 0o600 });
    await run(executable, ["--headless", "--disable-background-networking", "--disable-component-update", "--disable-extensions",
      "--no-first-run", "--disable-sync", `--user-data-dir=${join(directory, "profile")}`, "--no-pdf-header-footer",
      `--print-to-pdf=${output}`, "--timeout=10000", pathToFileURL(input).href], { windowsHide: true, timeout: 25000 });
    const pdf = await readFile(output);
    if (pdf.subarray(0, 5).toString("ascii") !== "%PDF-") throw new Error("Chrome did not create a PDF");
    return new Response(new Uint8Array(pdf), { headers: { ...headers, "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${filename}.pdf"` } });
  } catch (error) {
    console.error("Document PDF rendering failed", error instanceof Error ? error.name : "Unknown error");
    return privateDocumentError("PDF download failed. Retry, or use Print to save a PDF.", 503);
  } finally {
    if (directory && dirname(directory) === root) {
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        .catch(() => console.error("Could not remove a temporary PDF directory"));
    }
    activeRenders--;
  }
}
