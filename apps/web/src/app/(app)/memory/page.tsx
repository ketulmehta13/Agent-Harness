"use client";
// What the agent remembers about the user: facts (every run), the log (recalled by relevance) and
// skills (playbooks). One search box filters the open tab.
import { Search } from "lucide-react";
import { useDeferredValue, useState } from "react";
import { FactsPanel } from "@/components/memory/facts-panel";
import { LogPanel } from "@/components/memory/log-panel";
import { SkillsPanel } from "@/components/memory/skills-panel";
import { PageHeader } from "@/components/page-header";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function MemoryPage() {
  const [query, setQuery] = useState("");
  // Typing stays responsive; the lists refetch with the settled value.
  const q = useDeferredValue(query);

  return (
    <>
      <PageHeader title="Memory" description="What the agent remembers about you. Edit or delete anything: new runs use what's here." />
      <Tabs defaultValue="facts" className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <TabsList>
            <TabsTrigger value="facts">Facts</TabsTrigger>
            <TabsTrigger value="log">Log</TabsTrigger>
            <TabsTrigger value="skills">Skills</TabsTrigger>
          </TabsList>
          <div className="relative sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search memory" aria-label="Search memory" className="pl-8" type="search" />
          </div>
        </div>
        <TabsContent value="facts">
          <FactsPanel q={q} />
        </TabsContent>
        <TabsContent value="log">
          <LogPanel q={q} />
        </TabsContent>
        <TabsContent value="skills">
          <SkillsPanel q={q} />
        </TabsContent>
      </Tabs>
    </>
  );
}
