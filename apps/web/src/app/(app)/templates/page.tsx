"use client";
// Template gallery: pick a card, check the prefilled example, Run.
import { PageHeader } from "@/components/page-header";
import { TemplateGallery } from "@/components/templates/template-gallery";

export default function TemplatesPage() {
  return (
    <>
      <PageHeader title="Templates" description="Ready-made tasks. Each opens with a working example, so you can run it as is." />
      <TemplateGallery />
    </>
  );
}
