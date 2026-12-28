/** Only embed the workspace's loopback server, never the app itself. */
export function previewAddress(port: number, path: string, appOrigin: string): string | null {
  if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      !path.startsWith("/") || path.startsWith("//") || /[\\\r\n]/.test(path) || path.length > 2048) return null;
  const url = new URL(`http://localhost:${port}${path}`);
  return url.origin === appOrigin ? null : url.href;
}
