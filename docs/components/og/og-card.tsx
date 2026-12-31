import type { ReactNode } from "react";

import { pglite } from "@/lib/pglite";

/** The site's dark theme, for images that Satori renders. */
const COLORS = {
  background: "#131517",
  brand: "#f6f95c",
  faint: "#6c6e6a",
  foreground: "#f5f5ef",
  muted: "#a6a7a2",
} as const;

const MONO = "Geist Mono";
const TRAILING_PUNCTUATION = /[\s,.;:]+$/u;

/** Cuts at a word boundary, so a long description still fits two lines. */
const truncate = (text: string, max: number) => {
  if (text.length <= max) {
    return text;
  }
  const cut = text.slice(0, text.lastIndexOf(" ", max));
  return `${cut.replace(TRAILING_PUNCTUATION, "")}…`;
};

/** Short titles set large; long ones step down to stay within two lines. */
const titleSize = (title: string) => {
  if (title.length <= 20) {
    return 84;
  }
  return title.length <= 36 ? 68 : 56;
};

const ELEPHANT =
  "M288 88.0527L288 215.971C288 220.393 284.413 223.977 279.991 223.971L247.968 223.934C243.734 223.929 240.272 220.636 239.995 216.473C239.998 216.315 240 216.157 240 215.998L239.999 168C239.999 154.746 229.239 144.001 215.984 144.001C203.138 144.001 192.636 133.908 192 121.219V48.0115L248.03 48.0526C270.109 48.0689 288 65.9727 288 88.0527ZM128 48.0002L128 104.025C128 117.279 138.745 128.025 152 128.025H176L176 126.416C176 144.964 191.036 160 209.584 160C217.533 160 223.977 166.444 223.977 174.393L223.977 215.934C223.977 216.125 223.98 216.315 223.984 216.505C223.722 220.687 220.247 223.998 215.999 223.998L175.726 223.995L176 168.036C176.022 163.618 172.457 160.019 168.039 159.997C163.621 159.975 160.022 163.54 160 167.958L159.726 223.961L159.726 223.994L111.9 223.991V167.997C111.9 163.579 108.318 159.997 103.9 159.997C99.4816 159.997 95.8999 163.579 95.8999 167.997V223.99L55.9995 223.988C51.5814 223.987 48 220.406 48 215.988V88C48 65.9085 65.9087 47.9999 88.0002 48L128 48.0002ZM252.04 96.2172C252.04 89.5898 246.667 84.2172 240.04 84.2172C233.412 84.2172 228.04 89.5898 228.04 96.2172C228.04 102.845 233.412 108.217 240.04 108.217C246.667 108.217 252.04 102.845 252.04 96.2172Z";

const Elephant = ({ size }: { size: number }) => (
  <svg height={(size * 272) / 336} viewBox="0 0 336 272" width={size}>
    <path
      clipRule="evenodd"
      d={ELEPHANT}
      fill={COLORS.brand}
      fillRule="evenodd"
    />
  </svg>
);

const Wordmark = () => (
  <div style={{ alignItems: "center", display: "flex", gap: 16 }}>
    <Elephant size={52} />
    <div style={{ fontSize: 34, fontWeight: 500 }}>PGlite</div>
    <div
      style={{
        background: COLORS.faint,
        height: 28,
        marginLeft: 8,
        width: 2,
      }}
    />
    <div
      style={{
        color: COLORS.muted,
        fontFamily: MONO,
        fontSize: 18,
        letterSpacing: 1.4,
        marginLeft: 8,
        textTransform: "uppercase",
      }}
    >
      A Neon OSS project
    </div>
  </div>
);

const Eyebrow = ({ children }: { children: ReactNode }) => (
  <div
    style={{
      color: COLORS.muted,
      fontFamily: MONO,
      fontSize: 20,
      letterSpacing: 1.6,
      textTransform: "uppercase",
    }}
  >
    {children}
  </div>
);

/**
 * The dark ground, the dot grid, and a PGlite yellow horizon along the
 * bottom. No Neon green: it never shares a component with the yellow.
 */
const Frame = ({ children }: { children: ReactNode }) => (
  <div
    style={{
      backgroundColor: COLORS.background,
      backgroundImage:
        "radial-gradient(circle, rgba(246, 249, 92, 0.16) 1.4px, transparent 1.6px)",
      backgroundSize: "28px 28px",
      color: COLORS.foreground,
      display: "flex",
      flexDirection: "column",
      fontFamily: "Inter",
      height: "100%",
      padding: "56px 64px",
      position: "relative",
      width: "100%",
    }}
  >
    {children}
    <div
      style={{
        backgroundImage: `linear-gradient(to right, transparent, ${COLORS.brand} 30%, ${COLORS.brand} 70%, transparent)`,
        bottom: 0,
        height: 3,
        left: 0,
        opacity: 0.7,
        position: "absolute",
        right: 0,
      }}
    />
  </div>
);

/** The landing page's image: the headline, and the facts from the meta strip. */
export const OgHomeCard = () => (
  <Frame>
    <Wordmark />
    <div
      style={{
        display: "flex",
        flex: 1,
        flexDirection: "column",
        justifyContent: "center",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          fontSize: 88,
          fontWeight: 500,
          letterSpacing: -2,
          lineHeight: 1.04,
        }}
      >
        <div>Postgres,</div>
        <div style={{ display: "flex", gap: 22 }}>
          <span>embedded</span>
          <span style={{ color: COLORS.brand }}>anywhere.</span>
        </div>
      </div>
      <div
        style={{
          color: COLORS.muted,
          display: "flex",
          fontFamily: MONO,
          fontSize: 22,
          gap: 16,
          marginTop: 40,
        }}
      >
        {[
          `Postgres ${pglite.postgresMajor}`,
          `${pglite.gzippedMb}MB gzipped`,
          "Browser · Node · Bun · Deno",
        ].map((item, index) => (
          <div key={item} style={{ display: "flex", gap: 16 }}>
            {index > 0 ? <div style={{ color: COLORS.faint }}>|</div> : null}
            <div>{item}</div>
          </div>
        ))}
      </div>
    </div>
  </Frame>
);

/** A docs page: its section, title, and description. */
export const OgDocsCard = ({
  description,
  path,
  section,
  title,
}: {
  description?: string;
  /** Shown at the bottom, without the scheme: `pglite.dev/docs/...`. */
  path: string;
  section: string;
  title: string;
}) => (
  <Frame>
    <Wordmark />
    <div
      style={{
        display: "flex",
        flex: 1,
        flexDirection: "column",
        justifyContent: "center",
        maxWidth: 920,
      }}
    >
      <Eyebrow>{section}</Eyebrow>
      <div
        style={{
          fontSize: titleSize(title),
          fontWeight: 500,
          letterSpacing: -1,
          lineHeight: 1.08,
          marginTop: 20,
        }}
      >
        {title}
      </div>
      {description ? (
        <div
          style={{
            color: COLORS.muted,
            fontSize: 30,
            lineHeight: 1.4,
            marginTop: 24,
          }}
        >
          {truncate(description, 120)}
        </div>
      ) : null}
    </div>
    <div style={{ color: COLORS.faint, fontFamily: MONO, fontSize: 20 }}>
      {path}
    </div>
  </Frame>
);
