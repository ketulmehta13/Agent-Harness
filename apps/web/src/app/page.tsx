// Public landing page (Phase 10). Server component; the interactive sections are client islands.
import { FinalCta, Footer } from "@/components/landing/cta-footer";
import { Features } from "@/components/landing/features";
import { Hero } from "@/components/landing/hero";
import { HowItWorks } from "@/components/landing/how-it-works";
import { LandingNav } from "@/components/landing/landing-nav";
import { RunPreview } from "@/components/landing/run-preview";
import { Stats } from "@/components/landing/stats";

export default function Home() {
  return (
    <>
      <LandingNav />
      <main>
        <Hero />
        <HowItWorks />
        <Features />
        <RunPreview />
        <Stats />
        <FinalCta />
      </main>
      <Footer />
    </>
  );
}
