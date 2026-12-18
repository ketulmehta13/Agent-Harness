"use client";
// The form behind a template card: fields prefilled with a working example, so Run is the second click.
import { checkTemplateValues, type TaskTemplate } from "@harness/shared/template";
import { Loader2, Play, Trash2, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Pill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useStartRun } from "@/hooks/queries";

const defaults = (t: TaskTemplate) => Object.fromEntries(t.fields.map((f) => [f.name, f.default ?? ""]));

type Props = { template: TaskTemplate | null; onOpenChange: (open: boolean) => void; onPublish?: () => void; onDelete?: () => void };

export function TemplateDialog({ template, onOpenChange, onPublish, onDelete }: Props) {
  const router = useRouter();
  const start = useStartRun();
  const [values, setValues] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState(false);
  // Fresh example values each time a card is opened.
  useEffect(() => {
    if (template) {
      setValues(defaults(template));
      setTouched(false);
    }
  }, [template]);

  if (!template) return null;
  const errors = checkTemplateValues(template.fields, values);
  const invalid = Object.keys(errors).length > 0;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (invalid) return;
    start.mutate(
      { template: { id: template.id, values } },
      {
        onSuccess: ({ runId }) => {
          onOpenChange(false);
          router.push(`/runs/${runId}`);
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  const net = template.agent.allowOut.length ? `Network: ${template.agent.allowOut.join(", ")}` : "No network";
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>{template.title}</DialogTitle>
            <DialogDescription>{template.description}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap gap-1.5">
            <Pill>{template.agent.maxSteps} steps max</Pill>
            <Pill>{net}</Pill>
          </div>
          {template.fields.map((f) => {
            const id = `tpl-${f.name}`;
            const err = touched ? errors[f.name] : undefined;
            const common = {
              id,
              value: values[f.name] ?? "",
              onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setValues((v) => ({ ...v, [f.name]: e.target.value })),
              placeholder: f.placeholder,
              "aria-invalid": Boolean(err),
              "aria-describedby": err || f.help ? `${id}-help` : undefined,
              maxLength: f.maxLength,
            };
            return (
              <div key={f.name} className="space-y-1.5">
                <Label htmlFor={id}>
                  {f.label}
                  {!f.required && <span className="font-normal text-muted-foreground"> (optional)</span>}
                </Label>
                {f.type === "textarea" ? (
                  <Textarea {...common} rows={f.name === "csv" ? 7 : 3} className={f.name === "csv" ? "font-mono text-xs" : undefined} />
                ) : (
                  <Input {...common} type={f.type === "url" ? "url" : "text"} inputMode={f.type === "url" ? "url" : undefined} />
                )}
                {(err || f.help) && (
                  <p id={`${id}-help`} className={err ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                    {err ?? f.help}
                  </p>
                )}
              </div>
            );
          })}
          <DialogFooter className="gap-2">
            {(onPublish || onDelete) && (
              <div className="flex gap-1 sm:mr-auto">
                {onPublish && (
                  <Button type="button" variant="outline" onClick={onPublish}>
                    <Upload className="size-4" />
                    Publish
                  </Button>
                )}
                {onDelete && (
                  <Button type="button" variant="ghost" onClick={onDelete} aria-label="Delete template">
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            )}
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={start.isPending || (touched && invalid)}>
              {start.isPending ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
              Run
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
