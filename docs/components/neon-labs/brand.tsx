import type { SVGProps } from "react";

/*
 * Neon's logo, from neon.com/brand (neon-logo-{dark,light}-color.svg): the
 * mark in brand green and the "neon" wordmark in white or black.
 */
const MARK_PATH =
  "M43.9855 0.0123174V44L26.9857 29.2514V44H0.417969V0L43.9855 0.0123174ZM5.75846 38.6595H21.6452V17.5326L38.6453 32.5729V5.35124L5.75846 5.34181V38.6595Z";
const WORDMARK_PATH =
  "M79.0696 35.7042L62.1559 20.7349V35.4106H56.8359V9.06775L73.7497 24.037V9.36126H79.0696V35.7042ZM84.9261 35.4106V9.36126H100.849V14.6078H90.2461V19.7443H98.6479V24.8808H90.2461V30.1641H100.849V35.4106H84.9261ZM117.319 35.7042C109.944 35.7042 104 29.7605 104 22.386C104 15.0114 109.944 9.06775 117.319 9.06775C124.693 9.06775 130.637 15.0114 130.637 22.386C130.637 29.7605 124.693 35.7042 117.319 35.7042ZM117.319 30.5677C121.868 30.5677 125.28 26.8987 125.28 22.386C125.28 17.8732 121.868 14.2042 117.319 14.2042C112.769 14.2042 109.357 17.8732 109.357 22.386C109.357 26.8987 112.769 30.5677 117.319 30.5677ZM156.492 35.7042L139.578 20.7349V35.4106H134.258V9.06775L151.172 24.037V9.36126H156.492V35.7042Z";

export const NEON_BRAND_URL = "https://neon.com/brand";

const LOGO_COLORS = {
  dark: { mark: "#34D59A", wordmark: "white" },
  light: { mark: "#37C38F", wordmark: "black" },
} as const;

/** The official logo file for a dark or light background, as text to copy. */
export const neonLogoSvg = (theme: keyof typeof LOGO_COLORS) => {
  const colors = LOGO_COLORS[theme];
  return `<svg width="157" height="45" viewBox="0 0 157 45" fill="none" xmlns="http://www.w3.org/2000/svg">
<path d="${MARK_PATH}" fill="${colors.mark}"/>
<path d="${WORDMARK_PATH}" fill="${colors.wordmark}"/>
</svg>
`;
};

/** The logo for previews: the mark in brand green, the wordmark in the text color. */
export const NeonLogo = (props: SVGProps<SVGSVGElement>) => (
  <svg aria-hidden="true" fill="none" viewBox="0 0 157 45" {...props}>
    <path className="fill-neon-logo" d={MARK_PATH} />
    <path d={WORDMARK_PATH} fill="currentColor" />
  </svg>
);
