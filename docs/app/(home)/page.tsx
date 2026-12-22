import type { Metadata } from "next";

import { BenchmarksTeaser } from "@/components/landing/benchmarks-teaser";
import { CodeTabs } from "@/components/landing/code-tabs";
import { ExtensionsShowcase } from "@/components/landing/extensions-showcase";
import { Features } from "@/components/landing/features";
import { Hero } from "@/components/landing/hero";
import { NeonSection } from "@/components/landing/neon-section";
import { UseCases } from "@/components/landing/use-cases";

export const metadata: Metadata = {
  alternates: { canonical: "/", types: { "text/markdown": "/index.md" } },
};

const Page = () => (
  <>
    <Hero />
    <Features />
    <CodeTabs />
    <ExtensionsShowcase />
    <NeonSection />
    <UseCases />
    <BenchmarksTeaser />
  </>
);

export default Page;
