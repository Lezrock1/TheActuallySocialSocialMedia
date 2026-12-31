export function buildJoinUrl(code: string): string {
  const url = new URL("/join", window.location.origin);
  url.hash = new URLSearchParams({ code }).toString();
  return url.toString();
}

export function readJoinCode(hash: string): string {
  return new URLSearchParams(hash.replace(/^#/, "")).get("code") ?? "";
}
