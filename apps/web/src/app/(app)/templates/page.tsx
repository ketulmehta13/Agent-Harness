"use client";
// Template gallery: pick a card, check the prefilled example, Run.
import { Plus } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/page-header";
import { NewTemplateDialog } from "@/components/templates/new-template-dialog";
import { TemplateGallery } from "@/components/templates/template-gallery";
import { Button } from "@/components/ui/button";
import { useActiveWorkspace } from "@/hooks/workspaces";

export default function TemplatesPage() {
  const [creating, setCreating] = useState(false);
  const { can } = useActiveWorkspace();
  const newButton = can("member") ? (
    <Button onClick={() => setCreating(true)}>
      <Plus className="size-4" />
      New template
    </Button>
  ) : undefined;
  return (
    <>
      <PageHeader title="Templates" description="Ready-made tasks. Each opens with a working example, so you can run it as is." actions={newButton} />
      <TemplateGallery />
      <NewTemplateDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
