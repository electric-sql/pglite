import { getBreadcrumbItems } from "fumadocs-core/breadcrumb";

import { pglite } from "./pglite";
import {
  docsRoute,
  getPageImage,
  githubUrl,
  npmUrl,
  siteConfig,
} from "./shared";
import { source } from "./source";

type DocsPage = NonNullable<ReturnType<typeof source.getPage>>;

/** The site's host, as shown on images: `pglite.dev`. */
export const siteHost = new URL(siteConfig.url).host;

/**
 * The folders a docs page sits in, such as `Framework hooks`, with the URL
 * of each folder's index page when it has one. Top-level pages have none.
 */
export const getPageSections = (page: DocsPage) =>
  getBreadcrumbItems(page.url, source.getPageTree()).flatMap((item, depth) =>
    typeof item.name === "string"
      ? [
          {
            name: item.name,
            url:
              item.url ?? source.getPage(page.slugs.slice(0, depth + 1))?.url,
          },
        ]
      : []
  );

/*
 * Structured data, as schema.org JSON-LD. The nodes reference each other
 * by `@id`, so the publisher and the site are described once.
 */

const absolute = (path: string) => `${siteConfig.url}${path}`;

const ids = {
  publisher: `${siteConfig.publisher.url}/#organization`,
  software: absolute("/#software"),
  website: absolute("/#website"),
} as const;

const publisher = {
  "@id": ids.publisher,
  "@type": "Organization",
  name: siteConfig.publisher.name,
  url: siteConfig.publisher.url,
};

/** The landing page: the site, and PGlite as a free developer library. */
export const homeJsonLd = () => ({
  "@context": "https://schema.org",
  "@graph": [
    publisher,
    {
      "@id": ids.website,
      "@type": "WebSite",
      alternateName: siteHost,
      description: siteConfig.metaDescription,
      inLanguage: "en",
      name: siteConfig.name,
      publisher: { "@id": ids.publisher },
      url: absolute("/"),
    },
    {
      "@id": ids.software,
      "@type": "SoftwareApplication",
      applicationCategory: "DeveloperApplication",
      description: siteConfig.metaDescription,
      image: absolute("/opengraph-image"),
      license: "https://www.apache.org/licenses/LICENSE-2.0",
      name: siteConfig.name,
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
      operatingSystem: "Any (WebAssembly)",
      publisher: { "@id": ids.publisher },
      sameAs: [githubUrl, npmUrl],
      softwareVersion: pglite.version,
      url: absolute("/"),
    },
  ],
});

/** A docs page: the article, and its breadcrumb trail. */
export const docsPageJsonLd = (page: DocsPage) => {
  const url = absolute(page.url);
  const trail: { name: string; url: string }[] = [
    { name: "Docs", url: docsRoute },
  ];
  for (const section of getPageSections(page)) {
    if (section.url) {
      trail.push({ name: section.name, url: section.url });
    }
  }
  if (trail.at(-1)?.url !== page.url) {
    trail.push({ name: page.data.title, url: page.url });
  }

  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@id": `${url}#article`,
        "@type": "TechArticle",
        about: { "@id": ids.software },
        author: { "@id": ids.publisher },
        description: page.data.metaDescription ?? page.data.description,
        headline: page.data.metaTitle ?? page.data.title,
        image: absolute(getPageImage(page).url),
        inLanguage: "en",
        isPartOf: { "@id": ids.website },
        mainEntityOfPage: url,
        publisher,
        url,
      },
      {
        "@type": "BreadcrumbList",
        itemListElement: trail.map((crumb, index) => ({
          "@type": "ListItem",
          item: absolute(crumb.url),
          name: crumb.name,
          position: index + 1,
        })),
      },
    ],
  };
};
