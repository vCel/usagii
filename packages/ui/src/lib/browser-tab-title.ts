/** Chooses the page title, then the hostname, then a label supplied by the shell. */
export function browserTabTitle(
  tab: { readonly title: string; readonly url: string } | null | undefined,
  fallback: string,
): string {
  const title = tab?.title.trim();
  if (title) return title;
  if (tab && URL.canParse(tab.url)) return new URL(tab.url).hostname || fallback;
  return fallback;
}
