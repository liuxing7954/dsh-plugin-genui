function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[/\\]/.test(value) || value.startsWith("\\\\");
}

function isAbsoluteWorkspacePath(filePath: string): boolean {
  return filePath.startsWith("/") || isWindowsStylePath(filePath);
}

function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/%3A/gi, ":");
}

function encodeFilePath(filePath: string): string {
  return filePath.split("/").map(encodeSegment).join("/");
}

function sessionFileAddress(sessionId: string, filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "");
  return `dsh-resource://file/session/${encodeSegment(sessionId)}/${encodeFilePath(normalized)}`;
}

/**
 * Matches `@deepseek-ai/dsh-util-workspace-path` `fileAddressFor` without importing
 * a non-static DSH module into the plugin client bundle.
 */
export function fileAddressFor(sessionId: string, cwd: string | undefined, filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/");
  if (!isAbsoluteWorkspacePath(normalized)) {
    return sessionFileAddress(sessionId, normalized);
  }
  const root = cwd ? cwd.replace(/\\/g, "/").replace(/\/+$/, "") : "";
  if (root !== "" && normalized === root) {
    return sessionFileAddress(sessionId, "");
  }
  if (root !== "" && normalized.startsWith(`${root}/`)) {
    return sessionFileAddress(sessionId, normalized.slice(root.length + 1));
  }
  return sessionFileAddress(sessionId, normalized);
}
