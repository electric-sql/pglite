const REVALIDATE_SECONDS = 3600;

/**
 * Last week's npm downloads of `@electric-sql/pglite`, cached for an hour.
 * `null` when npm doesn't answer, so an outage hides the number instead of
 * failing the page.
 */
export const getWeeklyDownloads = async (): Promise<number | null> => {
  try {
    const response = await fetch(
      "https://api.npmjs.org/downloads/point/last-week/@electric-sql%2Fpglite",
      { next: { revalidate: REVALIDATE_SECONDS } }
    );
    if (!response.ok) {
      return null;
    }
    const { downloads } = (await response.json()) as { downloads?: unknown };
    return typeof downloads === "number" ? downloads : null;
  } catch {
    return null;
  }
};

export const formatCompact = (value: number) =>
  new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 1,
    notation: "compact",
  }).format(value);
