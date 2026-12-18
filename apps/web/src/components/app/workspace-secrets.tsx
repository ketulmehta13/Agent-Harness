"use client";
// Workspace page > Secrets (feature 17). Names only: a value is typed once, sent, and cleared from the form;
// the API never returns it. Runs use a secret through the bash_with_secrets tool, which gets it as an env var
// inside the sandbox for that one command, with the value masked in anything the model or the log sees.
import { SECRET_NAME } from "@harness/shared/secrets";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";

type SecretRow = { name: string; createdAt: string; updatedAt: string };

function useSecrets(wsId: string) {
  const qc = useQueryClient();
  const key = ["secrets", wsId];
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  return {
    list: useQuery({ queryKey: key, queryFn: () => api<{ secrets: SecretRow[]; available: boolean }>("/secrets") }),
    save: useMutation({
      mutationFn: ({ name, value }: { name: string; value: string }) => api(`/secrets/${name}`, { method: "PUT", body: { value } }),
      onSuccess: refresh,
    }),
    remove: useMutation({ mutationFn: (name: string) => api(`/secrets/${name}`, { method: "DELETE" }), onSuccess: refresh }),
  };
}

export function WorkspaceSecrets({ wsId, owner }: { wsId: string; owner: boolean }) {
  const { list, save, remove } = useSecrets(wsId);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const fail = (err: Error) => toast.error(err.message);
  const nameOk = SECRET_NAME.test(name);
  const rows = list.data?.secrets ?? [];
  const replacing = rows.some((s) => s.name === name);

  return (
    <section className="surface space-y-4 p-5" aria-label="Secrets">
      <div>
        <h2 className="text-sm font-semibold">Secrets</h2>
        <p className="text-xs text-muted-foreground">
          API tokens and passwords for runs in this workspace. A run names the secrets a command needs; they reach the sandbox as environment
          variables for that command only and are masked in its output. Values can&apos;t be viewed again after saving.
        </p>
      </div>

      {list.isLoading ? (
        <Skeleton className="h-16" />
      ) : list.isError ? (
        <p className="text-sm text-destructive">Couldn&apos;t load secrets: {list.error.message}</p>
      ) : !rows.length ? (
        <p className="text-sm text-muted-foreground">No secrets yet.{owner ? "" : " An owner can add them."}</p>
      ) : (
        <ul className="divide-y">
          {rows.map((s) => (
            <li key={s.name} className="flex flex-wrap items-center gap-3 py-2 text-sm">
              <KeyRound className="size-3.5 text-muted-foreground" aria-hidden />
              <code className="min-w-0 flex-1 truncate font-mono text-xs">{s.name}</code>
              <span className="text-xs text-muted-foreground">updated {new Date(s.updatedAt).toLocaleDateString()}</span>
              {owner && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={remove.isPending}
                  aria-label={`Delete ${s.name}`}
                  onClick={() => {
                    if (!window.confirm(`Delete ${s.name}? Runs that use it will fail until it's added again.`)) return;
                    remove.mutate(s.name, { onSuccess: () => toast.success(`${s.name} deleted`), onError: fail });
                  }}
                >
                  Delete
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {owner && list.data && !list.data.available && (
        <p className="text-xs text-muted-foreground">Adding secrets needs SECRETS_MASTER_KEY on this server. Existing ones can still be deleted.</p>
      )}
      {owner && list.data?.available && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate(
              { name, value },
              {
                onSuccess: () => {
                  toast.success(`${name} ${replacing ? "replaced" : "saved"}`);
                  setName("");
                  setValue("");
                },
                onError: fail,
              },
            );
          }}
        >
          <div className="min-w-40 flex-1 space-y-1.5">
            <Label htmlFor="secret-name">Name</Label>
            <Input
              id="secret-name"
              value={name}
              onChange={(e) => setName(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "_"))}
              placeholder="GITHUB_TOKEN"
              spellCheck={false}
              autoComplete="off"
              aria-invalid={name.length > 0 && !nameOk}
              className="font-mono"
            />
          </div>
          <div className="min-w-48 flex-[2] space-y-1.5">
            <Label htmlFor="secret-value">Value</Label>
            <Input id="secret-value" type="password" value={value} onChange={(e) => setValue(e.target.value)} autoComplete="new-password" spellCheck={false} />
          </div>
          <Button type="submit" disabled={!nameOk || value.length < 4 || save.isPending}>
            {replacing ? "Replace" : "Add"}
          </Button>
          {name.length > 0 && !nameOk && <p className="w-full text-xs text-destructive">Start with a letter; capitals, digits and _ only (max 64).</p>}
        </form>
      )}
    </section>
  );
}
